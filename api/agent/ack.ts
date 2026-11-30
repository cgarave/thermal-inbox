import type { VercelRequest, VercelResponse } from '@vercel/node';
import { readJsonBody, sendJson, verifyAgentSecret } from '../../lib/http.js';
import { getStore } from '../../lib/store.js';

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }

  if (!verifyAgentSecret(req)) {
    sendJson(res, 401, { error: 'Unauthorized' });
    return;
  }

  try {
    const body = await readJsonBody<{ id?: unknown }>(req);
    if (typeof body.id !== 'string' || !body.id.trim()) {
      sendJson(res, 400, { error: 'Missing message id.' });
      return;
    }

    const store = getStore();
    const updated = await store.ackMessage(body.id.trim());
    sendJson(res, 200, { ok: true, message: updated });
  } catch (err) {
    console.error('POST /api/agent/ack error:', err);
    sendJson(res, 500, { error: 'Agent ack failed' });
  }
}
