import 'dotenv/config';
import crypto from 'node:crypto';
import readline from 'node:readline';
import type { ReceiptMessage } from '../lib/types.js';
import { checkMacBluetoothPrinter, printReceipt, type PrinterOptions } from './printer.js';

const apiBaseUrl = (process.env.API_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
const agentSecret = process.env.AGENT_SECRET?.trim() || '';
const pollIntervalMs = Math.max(1000, Number(process.env.POLL_INTERVAL_MS || '2500'));

const printerOptions: PrinterOptions = {
  portPath: process.env.PRINTER_PORT?.trim() || '/dev/cu.PT210L_30CC',
  baudRate: Number(process.env.PRINTER_BAUD || '9600'),
  dryRun: process.env.PRINTER_DRY_RUN === 'true',
  cut: process.env.PRINTER_CUT === 'true',
  recipientName: process.env.RECIPIENT_NAME?.trim() || 'Rav',
};

if (!agentSecret) {
  console.error('Error: AGENT_SECRET is not set. Add it to your .env file.');
  process.exit(1);
}

let paused = false;
let shuttingDown = false;
let printerBackoffUntil = 0;

function log(msg: string): void {
  const ts = new Date().toLocaleTimeString();
  console.log(`[${ts}] ${msg}`);
}

async function pollServer(): Promise<{ messages: ReceiptMessage[]; recipientName?: string }> {
  const res = await fetch(`${apiBaseUrl}/api/agent/poll`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${agentSecret}`,
    },
    body: JSON.stringify({ paused }),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Poll failed (${res.status}): ${text}`);
  }

  return (await res.json()) as { messages: ReceiptMessage[]; recipientName?: string };
}

async function ackMessage(id: string): Promise<void> {
  const res = await fetch(`${apiBaseUrl}/api/agent/ack`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${agentSecret}`,
    },
    body: JSON.stringify({ id }),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Ack failed (${res.status}): ${text}`);
  }
}

async function printTestReceipt(): Promise<void> {
  const testMsg: ReceiptMessage = {
    id: crypto.randomUUID(),
    name: 'System Test',
    message: 'Hello! Your 58mm Bluetooth thermal printer is connected and ready.',
    createdAt: Date.now(),
    printedAt: null,
    status: 'queued',
  };
  log('Printing test receipt...');
  await printReceipt(testMsg, printerOptions);
  log('Test receipt sent!');
}

function setupKeyboardControls(): void {
  if (!process.stdin.isTTY) return;

  readline.emitKeypressEvents(process.stdin);
  process.stdin.setRawMode(true);

  process.stdin.on('keypress', (_str, key) => {
    if (key.ctrl && key.name === 'c') {
      shuttingDown = true;
      log('Shutting down agent...');
      process.exit(0);
    }

    if (key.name === 'p') {
      paused = !paused;
      log(paused ? 'Printing PAUSED (incoming messages stay queued).' : 'Printing RESUMED.');
    } else if (key.name === 't') {
      void printTestReceipt().catch((err) => {
        log(`Test print failed: ${err instanceof Error ? err.message : String(err)}`);
      });
    } else if (key.name === 'q') {
      shuttingDown = true;
      log('Shutting down agent...');
      process.exit(0);
    }
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main(): Promise<void> {
  log(`Starting Mac Print Agent`);
  log(`API:     ${apiBaseUrl}`);
  log(`Printer: ${printerOptions.dryRun ? 'DRY-RUN (terminal only)' : `${printerOptions.portPath} @ ${printerOptions.baudRate}`}`);
  if (process.stdin.isTTY) {
    log(`Keys:    [p] pause/resume  |  [t] test print  |  [q] quit`);
  }

  if (!printerOptions.dryRun && process.platform === 'darwin' && process.env.PRINTER_TRANSPORT !== 'serial') {
    try {
      const check = await checkMacBluetoothPrinter(printerOptions.portPath);
      log(`Bluetooth: ${check}`);
    } catch (err) {
      log(`Bluetooth check warning: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  setupKeyboardControls();

  while (!shuttingDown) {
    try {
      const data = await pollServer();
      if (data.recipientName) {
        printerOptions.recipientName = data.recipientName;
      }

      if (!paused && data.messages.length > 0) {
        if (Date.now() < printerBackoffUntil) {
          log(`${data.messages.length} queued message(s) waiting for printer retry...`);
        } else {
          for (const msg of data.messages) {
            if (paused || shuttingDown) break;
            try {
              log(`Printing #${msg.id.slice(0, 8)} from "${msg.name}"...`);
              await printReceipt(msg, printerOptions);
              await ackMessage(msg.id);
              log(`Printed & acknowledged #${msg.id.slice(0, 8)}.`);
            } catch (printErr) {
              const message = printErr instanceof Error ? printErr.message : String(printErr);
              log(`Printer write error (${message}). Will retry in 10s without dropping message.`);
              printerBackoffUntil = Date.now() + 10_000;
              break;
            }
          }
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const cause =
        err instanceof Error && err.cause instanceof Error ? ` (${err.cause.message})` : '';
      log(`Poll error: ${message}${cause} — is the server at ${apiBaseUrl} running?`);
    }

    await sleep(pollIntervalMs);
  }
}

void main();
