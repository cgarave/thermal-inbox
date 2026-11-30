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
    const body = await readJsonBody<{ paused?: unknown }>(req);
    const paused = Boolean(body.paused);
    const store = getStore();

    await store.heartbeat(paused);
    const messages = paused ? [] : await store.peekQueue(5);

    sendJson(res, 200, {
      ok: true,
      paused,
      messages,
      recipientName: process.env.RECIPIENT_NAME?.trim() || 'Rav',
    });
  } catch (err) {
    console.error('POST /api/agent/poll error:', err);
    sendJson(res, 500, { error: 'Agent poll failed' });
  }
}
