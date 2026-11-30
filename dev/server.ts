import 'dotenv/config';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import ackHandler from '../api/agent/ack.js';
import pollHandler from '../api/agent/poll.js';
import configHandler from '../api/config.js';
import messageStatusHandler from '../api/message-status.js';
import messagesHandler from '../api/messages.js';

const PORT = Number(process.env.PORT || '3000');
const PUBLIC_DIR = path.resolve(process.cwd(), 'public');

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function adaptResponse(res: http.ServerResponse): VercelResponse {
  const vRes = res as unknown as VercelResponse;
  vRes.status = (code: number) => {
    res.statusCode = code;
    return vRes;
  };
  vRes.send = (body: unknown) => {
    if (typeof body === 'string' || Buffer.isBuffer(body)) {
      res.end(body);
    } else if (body !== undefined) {
      if (!res.getHeader('Content-Type')) {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
      }
      res.end(JSON.stringify(body));
    } else {
      res.end();
    }
    return vRes;
  };
  vRes.json = (body: unknown) => {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(body));
    return vRes;
  };
  return vRes;
}

async function serveStatic(pathname: string, res: http.ServerResponse): Promise<boolean> {
  const safePath = pathname === '/' ? '/index.html' : pathname;
  const resolved = path.resolve(PUBLIC_DIR, `.${safePath}`);
  if (!resolved.startsWith(PUBLIC_DIR)) {
    return false;
  }

  try {
    const stat = await fs.stat(resolved);
    if (!stat.isFile()) return false;
    const ext = path.extname(resolved);
    res.statusCode = 200;
    res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');
    res.end(await fs.readFile(resolved));
    return true;
  } catch {
    return false;
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://localhost:${PORT}`);
  const vReq = req as unknown as VercelRequest;
  vReq.query = Object.fromEntries(url.searchParams.entries());
  const vRes = adaptResponse(res);

  if (url.pathname === '/api/config') {
    await configHandler(vReq, vRes);
    return;
  }

  if (url.pathname === '/api/messages') {
    await messagesHandler(vReq, vRes);
    return;
  }

  if (url.pathname.startsWith('/api/messages/')) {
    const id = url.pathname.slice('/api/messages/'.length);
    vReq.query = { ...vReq.query, id };
    await messageStatusHandler(vReq, vRes);
    return;
  }

  if (url.pathname === '/api/agent/poll') {
    await pollHandler(vReq, vRes);
    return;
  }

  if (url.pathname === '/api/agent/ack') {
    await ackHandler(vReq, vRes);
    return;
  }

  const served = await serveStatic(url.pathname, res);
  if (!served) {
    res.statusCode = 404;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end('Not found');
  }
});

server.listen(PORT, () => {
  console.log(`Ambrocia local dev server running at http://localhost:${PORT}`);
  console.log(
    process.env.UPSTASH_REDIS_REST_URL
      ? 'Storage: Upstash Redis'
      : 'Storage: Local file (.local-queue.json)',
  );
});
