import type { VercelRequest, VercelResponse } from '@vercel/node';
import { sendJson } from '../lib/http.js';
import { MAX_MESSAGE_LENGTH, MAX_NAME_LENGTH, RECEIPT_COLUMNS } from '../lib/receipt.js';
import { getStore } from '../lib/store.js';
import type { PublicConfig } from '../lib/types.js';

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== 'GET') {
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }

  try {
    const store = getStore();
    const [agentStatus, queueCount] = await Promise.all([
      store.getAgentStatus(),
      store.getQueueCount(),
    ]);
    const payload: PublicConfig = {
      recipientName: process.env.RECIPIENT_NAME?.trim() || 'Rav',
      maxMessageLength: MAX_MESSAGE_LENGTH,
      maxNameLength: MAX_NAME_LENGTH,
      columns: RECEIPT_COLUMNS,
      printerOnline: agentStatus.online,
      printerPaused: agentStatus.paused,
      queueCount,
    };
    sendJson(res, 200, payload);
  } catch (err) {
    console.error('GET /api/config error:', err);
    const message = err instanceof Error ? err.message : 'Server configuration error';
    sendJson(res, 500, { error: message });
  }
}
