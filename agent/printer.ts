import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { SerialPort } from 'serialport';
import { buildEscPosReceipt, formatReceipt } from '../lib/receipt.js';
import type { ReceiptMessage } from '../lib/types.js';

const execFileAsync = promisify(execFile);

const BT_SWIFT_PATH = path.resolve(process.cwd(), 'agent/bt-print.swift');
const BT_BIN_PATH = path.resolve(process.cwd(), 'agent/bt-print');

export interface PrinterOptions {
  portPath: string;
  baudRate: number;
  dryRun: boolean;
  cut: boolean;
  recipientName: string;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function writeAndDrain(port: SerialPort, buffer: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    port.write(buffer, (writeErr) => {
      if (writeErr) {
        reject(writeErr);
        return;
      }
      port.drain((drainErr) => {
        if (drainErr) {
          reject(drainErr);
          return;
        }
        resolve();
      });
    });
  });
}

function openSerialPort(portPath: string, baudRate: number): Promise<SerialPort> {
  return new Promise((resolve, reject) => {
    const port = new SerialPort({
      path: portPath,
      baudRate,
      autoOpen: false,
    });

    port.open((err) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(port);
    });
  });
}

function closeSerialPort(port: SerialPort): Promise<void> {
  return new Promise((resolve) => {
    if (!port.isOpen) {
      resolve();
      return;
    }
    port.close(() => resolve());
  });
}

async function ensureMacBluetoothHelper(): Promise<string> {
  let needsCompile = false;
  try {
    const [swiftStat, binStat] = await Promise.all([
      fs.stat(BT_SWIFT_PATH),
      fs.stat(BT_BIN_PATH),
    ]);
    if (swiftStat.mtimeMs > binStat.mtimeMs) {
      needsCompile = true;
    }
  } catch {
    needsCompile = true;
  }

  if (needsCompile) {
    await execFileAsync('swiftc', [
      '-O',
      BT_SWIFT_PATH,
      '-o',
      BT_BIN_PATH,
      '-framework',
      'IOBluetooth',
      '-framework',
      'Foundation',
    ]);
  }

  return BT_BIN_PATH;
}

function sendViaMacBluetooth(binPath: string, deviceTarget: string, bytes: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(binPath, ['--device', deviceTarget], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => reject(err));
    child.on('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(stderr.trim() || `bt-print exited with code ${code}`));
      }
    });

    child.stdin.end(bytes);
  });
}

function shouldUseMacBluetooth(): boolean {
  if (process.platform !== 'darwin') return false;
  return process.env.PRINTER_TRANSPORT?.trim().toLowerCase() !== 'serial';
}

export async function checkMacBluetoothPrinter(portPath: string): Promise<string> {
  const binPath = await ensureMacBluetoothHelper();
  const { stdout } = await execFileAsync(binPath, ['--device', portPath, '--check']);
  return stdout.trim();
}

export async function printReceipt(msg: ReceiptMessage, options: PrinterOptions): Promise<void> {
  const formatted = formatReceipt(msg, options.recipientName);

  if (options.dryRun) {
    console.log('\n[DRY-RUN RECEIPT]');
    console.log(formatted.previewText);
    console.log('[END RECEIPT]\n');
    return;
  }

  const bytes = buildEscPosReceipt(msg, options.recipientName, { cut: options.cut });

  if (shouldUseMacBluetooth()) {
    const binPath = await ensureMacBluetoothHelper();
    await sendViaMacBluetooth(binPath, options.portPath, bytes);
    return;
  }

  const port = await openSerialPort(options.portPath, options.baudRate);
  try {
    await writeAndDrain(port, bytes);
    await delay(450);
  } finally {
    await closeSerialPort(port);
  }
}
