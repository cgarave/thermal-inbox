import { SerialPort } from 'serialport';
import { buildEscPosReceipt, formatReceipt } from '../lib/receipt';
import type { ReceiptMessage } from '../lib/types';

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
    const port = new SerialPort(
      {
        path: portPath,
        baudRate,
        autoOpen: false,
      },
    );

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

export async function printReceipt(msg: ReceiptMessage, options: PrinterOptions): Promise<void> {
  const formatted = formatReceipt(msg, options.recipientName);

  if (options.dryRun) {
    console.log('\n[DRY-RUN RECEIPT]');
    console.log(formatted.previewText);
    console.log('[END RECEIPT]\n');
    return;
  }

  const bytes = buildEscPosReceipt(msg, options.recipientName, { cut: options.cut });
  const port = await openSerialPort(options.portPath, options.baudRate);

  try {
    await writeAndDrain(port, bytes);
    // Allow Bluetooth SPP RFCOMM buffer to finish flushing to PT-210 before closing
    await delay(450);
  } finally {
    await closeSerialPort(port);
  }
}
