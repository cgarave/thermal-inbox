import { describe, expect, it } from 'vitest';
import {
  buildEscPosReceipt,
  formatReceipt,
  RECEIPT_COLUMNS,
  sanitizeForThermal,
  wrapText,
} from '../lib/receipt.js';
import type { ReceiptMessage } from '../lib/types.js';

describe('sanitizeForThermal', () => {
  it('strips ESC/GS control sequences while keeping safe ASCII and newlines', () => {
    const malicious = 'Hello\x1b@\x1dV\x00\nWorld — “test”';
    expect(sanitizeForThermal(malicious, true)).toBe('Hello@V\nWorld - "test"');
  });

  it('strips newlines when allowNewlines is false', () => {
    expect(sanitizeForThermal('Alice\nBob', false)).toBe('AliceBob');
  });
});

describe('wrapText', () => {
  it('wraps lines within 32 characters without breaking short words', () => {
    const lines = wrapText('This is a sample anonymous note for the 58mm thermal printer.');
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) {
      expect(line.length).toBeLessThanOrEqual(RECEIPT_COLUMNS);
    }
  });

  it('splits single words longer than 32 characters', () => {
    const longWord = 'a'.repeat(40);
    const lines = wrapText(longWord);
    expect(lines).toEqual(['a'.repeat(32), 'a'.repeat(8)]);
  });
});

describe('formatReceipt & buildEscPosReceipt', () => {
  const sample: ReceiptMessage = {
    id: '12345678-abcd-ef00-1111-222233334444',
    name: 'Anonymous',
    message: 'Have a great day!',
    createdAt: new Date('2026-11-30T14:30:00').getTime(),
    printedAt: null,
    status: 'queued',
  };

  it('formats 32-column receipt lines cleanly', () => {
    const formatted = formatReceipt(sample, 'Rave');
    expect(formatted.header).toBe('ANONYMOUS NOTE');
    expect(formatted.fromLines).toEqual(['From: Anonymous']);
    expect(formatted.toLines).toEqual(['To: Rave']);
    expect(formatted.bodyLines).toEqual(['Have a great day!']);
    expect(formatted.footerLine).toBe('#12345678');
  });

  it('builds ESC/POS buffer with init and feed bytes, and optional cut', () => {
    const noCut = buildEscPosReceipt(sample, 'Rav', { cut: false });
    expect(noCut[0]).toBe(0x1b);
    expect(noCut[1]).toBe(0x40);
    expect(noCut.includes(Buffer.from([0x1d, 0x56]))).toBe(false);

    const withCut = buildEscPosReceipt(sample, 'Rav', { cut: true });
    expect(withCut.includes(Buffer.from([0x1d, 0x56, 0x42, 0x00]))).toBe(true);
  });
});
