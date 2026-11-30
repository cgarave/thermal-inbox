import type { VercelRequest, VercelResponse } from '@vercel/node';
import { sendJson } from '../lib/http.js';
import { getStore } from '../lib/store.js';

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== 'GET') {
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }

  const rawId = req.query.id;
  const id = Array.isArray(rawId) ? rawId[0] : rawId;

  if (!id || typeof id !== 'string') {
    sendJson(res, 400, { error: 'Missing message id.' });
    return;
  }

  try {
    const store = getStore();
    const msg = await store.getMessage(id);
    if (!msg) {
      sendJson(res, 404, { error: 'Message not found.' });
      return;
    }
    sendJson(res, 200, {
      id: msg.id,
      status: msg.status,
      createdAt: msg.createdAt,
      printedAt: msg.printedAt,
    });
  } catch (err) {
    console.error('GET /api/messages/[id] error:', err);
    sendJson(res, 500, { error: 'Failed to fetch message status.' });
  }
}
