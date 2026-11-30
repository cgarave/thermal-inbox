import crypto from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { getClientIp, readJsonBody, sendJson } from '../lib/http.js';
import { MAX_MESSAGE_LENGTH, MAX_NAME_LENGTH } from '../lib/receipt.js';
import { getStore } from '../lib/store.js';
import type { ReceiptMessage } from '../lib/types.js';

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }

  try {
    const body = await readJsonBody<{ message?: unknown; name?: unknown }>(req);

    if (typeof body.message !== 'string') {
      sendJson(res, 400, { error: 'Message is required.' });
      return;
    }

    const message = body.message.trim();
    if (message.length === 0) {
      sendJson(res, 400, { error: 'Message cannot be empty.' });
      return;
    }
    if (message.length > MAX_MESSAGE_LENGTH) {
      sendJson(res, 400, {
        error: `Message must be ${MAX_MESSAGE_LENGTH} characters or fewer.`,
      });
      return;
    }

    let name = 'Anonymous';
    if (body.name !== undefined && body.name !== null) {
      if (typeof body.name !== 'string') {
        sendJson(res, 400, { error: 'Name must be a string.' });
        return;
      }
      const trimmedName = body.name.trim();
      if (trimmedName.length > MAX_NAME_LENGTH) {
        sendJson(res, 400, {
          error: `Name must be ${MAX_NAME_LENGTH} characters or fewer.`,
        });
        return;
      }
      if (trimmedName.length > 0) {
        name = trimmedName;
      }
    }

    const store = getStore();
    const maxRequests = Number(process.env.RATE_LIMIT_MAX || '5');
    const windowSeconds = Number(process.env.RATE_LIMIT_WINDOW_SECONDS || '600');
    const ip = getClientIp(req);
    const rate = await store.checkRateLimit(ip, maxRequests, windowSeconds);

    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSeconds));
      sendJson(res, 429, {
        error: `Slow down — you can send another receipt in ${rate.retryAfterSeconds}s.`,
        retryAfterSeconds: rate.retryAfterSeconds,
      });
      return;
    }

    const receipt: ReceiptMessage = {
      id: crypto.randomUUID(),
      name,
      message,
      createdAt: Date.now(),
      printedAt: null,
      status: 'queued',
    };

    await store.enqueueMessage(receipt);
    sendJson(res, 201, receipt);
  } catch (err) {
    if (err instanceof SyntaxError) {
      sendJson(res, 400, { error: 'Invalid JSON request body.' });
      return;
    }
    console.error('POST /api/messages error:', err);
    sendJson(res, 500, { error: 'Failed to queue message.' });
  }
}
