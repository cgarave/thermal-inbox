import type { ReceiptMessage } from './types.js';

export const RECEIPT_COLUMNS = 32;
export const MAX_MESSAGE_LENGTH = 500;
export const MAX_NAME_LENGTH = 40;

const ESC = 0x1b;
const GS = 0x1d;

/**
 * Normalize common Unicode punctuation and strip control characters
 * so untrusted user input cannot inject ESC/POS control sequences.
 */
export function sanitizeForThermal(input: string, allowNewlines = true): string {
  const normalized = input
    .replace(/\r\n?/g, '\n')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\u00A0/g, ' ');

  let result = '';
  for (const ch of normalized) {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === '\n' && allowNewlines) {
      result += '\n';
    } else if (code >= 0x20 && code <= 0x7e) {
      result += ch;
    } else if (code === 0x09) {
      result += ' ';
    } else if (code > 0x7e) {
      // Replace unsupported non-ASCII / emojis with '?' or skip cleanly
      // Keeping ASCII-safe fallback prevents garbled codepage output on PT-210.
      result += '?';
    }
  }
  return result;
}

/**
 * Word-wrap text to fit strictly within `columns` characters per line.
 */
export function wrapText(text: string, columns = RECEIPT_COLUMNS): string[] {
  const paragraphs = text.split('\n');
  const lines: string[] = [];

  for (const para of paragraphs) {
    const trimmedRight = para.replace(/\s+$/g, '');
    if (trimmedRight.length === 0) {
      lines.push('');
      continue;
    }

    const words = trimmedRight.trim().split(/\s+/);
    let current = '';

    for (const word of words) {
      if (word.length > columns) {
        if (current) {
          lines.push(current);
          current = '';
        }
        for (let i = 0; i < word.length; i += columns) {
          const chunk = word.slice(i, i + columns);
          if (chunk.length === columns) {
            lines.push(chunk);
          } else {
            current = chunk;
          }
        }
        continue;
      }

      if (!current) {
        current = word;
      } else if (current.length + 1 + word.length <= columns) {
        current += ' ' + word;
      } else {
        lines.push(current);
        current = word;
      }
    }

    if (current) {
      lines.push(current);
    }
  }

  return lines.length > 0 ? lines : [''];
}

export function formatTimestamp(epochMs: number): string {
  const d = new Date(epochMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  const year = d.getFullYear();
  const month = pad(d.getMonth() + 1);
  const day = pad(d.getDate());
  const hours = pad(d.getHours());
  const mins = pad(d.getMinutes());
  return `${year}-${month}-${day} ${hours}:${mins}`;
}

export function centerLine(text: string, columns = RECEIPT_COLUMNS): string {
  const clean = text.slice(0, columns);
  const leftPad = Math.max(0, Math.floor((columns - clean.length) / 2));
  return ' '.repeat(leftPad) + clean;
}

export interface FormattedReceipt {
  header: string;
  subHeader: string;
  fromLines: string[];
  timeLine: string;
  bodyLines: string[];
  footerLine: string;
  previewText: string;
}

/**
 * Produce the exact 32-column receipt layout shared between dry-run and ESC/POS printing.
 */
export function formatReceipt(msg: ReceiptMessage, recipientName: string): FormattedReceipt {
  const safeRecipient = sanitizeForThermal(recipientName, false).trim() || 'Inbox';
  const safeName = sanitizeForThermal(msg.name, false).trim() || 'Anonymous';
  const safeMessage = sanitizeForThermal(msg.message, true).trim();

  const header = `FOR: ${safeRecipient.toUpperCase()}`.slice(0, RECEIPT_COLUMNS);
  const subHeader = 'ANONYMOUS NOTE';
  const divider = '-'.repeat(RECEIPT_COLUMNS);
  const fromLines = wrapText(`From: ${safeName}`, RECEIPT_COLUMNS);
  const timeLine = `Sent: ${formatTimestamp(msg.createdAt)}`.slice(0, RECEIPT_COLUMNS);
  const bodyLines = wrapText(safeMessage, RECEIPT_COLUMNS);
  const footerLine = `#${msg.id.slice(0, 8)}`;

  const previewLines = [
    divider,
    centerLine(header, RECEIPT_COLUMNS),
    centerLine(subHeader, RECEIPT_COLUMNS),
    divider,
    ...fromLines,
    timeLine,
    divider,
    ...bodyLines,
    divider,
    centerLine(footerLine, RECEIPT_COLUMNS),
    divider,
  ];

  return {
    header,
    subHeader,
    fromLines,
    timeLine,
    bodyLines,
    footerLine,
    previewText: previewLines.join('\n'),
  };
}

/**
 * Build raw ESC/POS bytes for 58mm thermal printers (Goojprt PT-210 / standard ESC/POS).
 */
export function buildEscPosReceipt(
  msg: ReceiptMessage,
  recipientName: string,
  options: { cut?: boolean } = {},
): Buffer {
  const receipt = formatReceipt(msg, recipientName);
  const divider = '-'.repeat(RECEIPT_COLUMNS);
  const chunks: Buffer[] = [];

  const pushBytes = (...bytes: number[]) => chunks.push(Buffer.from(bytes));
  const pushText = (line: string) => chunks.push(Buffer.from(line + '\n', 'ascii'));

  // Initialize printer (ESC @)
  pushBytes(ESC, 0x40);

  // Center alignment + bold ON for header
  pushBytes(ESC, 0x61, 0x01);
  pushBytes(ESC, 0x45, 0x01);
  pushText(divider);
  pushText(receipt.header);
  pushText(receipt.subHeader);
  pushBytes(ESC, 0x45, 0x00);

  // Left alignment for metadata + message body
  pushBytes(ESC, 0x61, 0x00);
  pushText(divider);
  for (const line of receipt.fromLines) {
    pushText(line);
  }
  pushText(receipt.timeLine);
  pushText(divider);

  for (const line of receipt.bodyLines) {
    pushText(line);
  }

  pushText(divider);
  pushBytes(ESC, 0x61, 0x01);
  pushText(receipt.footerLine);
  pushBytes(ESC, 0x61, 0x00);

  // Feed 4 lines so the text clears the PT-210 tear bar cleanly
  pushBytes(ESC, 0x64, 0x04);

  if (options.cut) {
    // Partial cut (GS V 66 0) for printers equipped with an auto-cutter
    pushBytes(GS, 0x56, 0x42, 0x00);
  }

  return Buffer.concat(chunks);
}
