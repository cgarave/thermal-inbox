import Foundation
import IOBluetooth

final class RFCOMMDelegate: NSObject, IOBluetoothRFCOMMChannelDelegate {
    var receivedData = Data()
    var closed = false

    func rfcommChannelData(
        _ rfcommChannel: IOBluetoothRFCOMMChannel!,
        data dataPointer: UnsafeMutableRawPointer!,
        length dataLength: Int
    ) {
        receivedData.append(Data(bytes: dataPointer, count: dataLength))
    }

    func rfcommChannelClosed(_ rfcommChannel: IOBluetoothRFCOMMChannel!) {
        closed = true
    }
}

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}

func normalizeTarget(_ raw: String) -> String {
    var value = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if value.hasPrefix("/dev/cu.") {
        value = String(value.dropFirst("/dev/cu.".count))
    } else if value.hasPrefix("/dev/tty.") {
        value = String(value.dropFirst("/dev/tty.".count))
    }
    return value
}

func findDevice(target: String) -> IOBluetoothDevice {
    guard let devices = IOBluetoothDevice.pairedDevices() as? [IOBluetoothDevice], !devices.isEmpty else {
        fail("No paired Bluetooth devices found on this Mac.")
    }

    let normalized = normalizeTarget(target).lowercased()
    let normalizedAddr = normalized.replacingOccurrences(of: ":", with: "-")

    if let exact = devices.first(where: {
        let name = ($0.name ?? "").lowercased()
        let addr = ($0.addressString ?? "").lowercased()
        return name == normalized || addr == normalizedAddr
    }) {
        return exact
    }

    if let partial = devices.first(where: {
        let name = ($0.name ?? "").lowercased()
        return !normalized.isEmpty && name.contains(normalized)
    }) {
        return partial
    }

    let available = devices.compactMap { $0.name }.joined(separator: ", ")
    fail("Bluetooth printer '\(target)' not found in paired devices. Paired: \(available)")
}

func resolveRFCOMMChannelID(_ device: IOBluetoothDevice) -> BluetoothRFCOMMChannelID {
    if let services = device.services as? [IOBluetoothSDPServiceRecord] {
        for service in services {
            var ch: BluetoothRFCOMMChannelID = 0
            if service.getRFCOMMChannelID(&ch) == kIOReturnSuccess && ch > 0 {
                return ch
            }
        }
    }
    return 1
}

var target = "PT210L_30CC"
var checkOnly = false

var idx = 1
while idx < CommandLine.arguments.count {
    let arg = CommandLine.arguments[idx]
    if arg == "--device", idx + 1 < CommandLine.arguments.count {
        target = CommandLine.arguments[idx + 1]
        idx += 2
    } else if arg == "--check" {
        checkOnly = true
        idx += 1
    } else {
        idx += 1
    }
}

let payload: Data
if checkOnly {
    payload = Data([0x10, 0x04, 0x01])
} else {
    payload = FileHandle.standardInput.readDataToEndOfFile()
    if payload.isEmpty {
        exit(0)
    }
}

let device = findDevice(target: target)
let channelID = resolveRFCOMMChannelID(device)
let delegate = RFCOMMDelegate()

if device.isConnected() {
    _ = device.closeConnection()
    RunLoop.current.run(until: Date().addingTimeInterval(0.8))
}

var channelRef: IOBluetoothRFCOMMChannel?
var openRC: IOReturn = kIOReturnError
for attempt in 1...2 {
    openRC = device.openRFCOMMChannelSync(&channelRef, withChannelID: channelID, delegate: delegate)
    if openRC == kIOReturnSuccess, let ch = channelRef, ch.isOpen() {
        break
    }
    _ = device.closeConnection()
    if attempt < 2 {
        RunLoop.current.run(until: Date().addingTimeInterval(0.8))
    }
}
guard openRC == kIOReturnSuccess, let channel = channelRef, channel.isOpen() else {
    _ = device.closeConnection()
    fail("Failed to open Bluetooth RFCOMM channel \(channelID) on '\(device.name ?? target)' (IOReturn \(openRC)). Is the printer powered on and in range?")
}

let mtu = max(64, min(Int(channel.getMTU()), 256))
var offset = 0
while offset < payload.count {
    let end = min(offset + mtu, payload.count)
    var chunk = [UInt8](payload[offset..<end])
    let writeRC = channel.writeSync(&chunk, length: UInt16(chunk.count))
    if writeRC != kIOReturnSuccess {
        channel.close()
        device.closeConnection()
        fail("Bluetooth RFCOMM writeSync failed (IOReturn \(writeRC)).")
    }
    offset = end
    RunLoop.current.run(until: Date().addingTimeInterval(0.03))
}

let settleSeconds = checkOnly ? 0.6 : 0.5
RunLoop.current.run(until: Date().addingTimeInterval(settleSeconds))

if checkOnly {
    let hex = delegate.receivedData.map { String(format: "%02x", $0) }.joined(separator: " ")
    print("OK device=\(device.name ?? target) channel=\(channelID) mtu=\(channel.getMTU()) status_rx=\(hex.isEmpty ? "none" : hex)")
}

channel.close()
device.closeConnection()
