import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import ackHandler from '../api/agent/ack.js';
import pollHandler from '../api/agent/poll.js';
import configHandler from '../api/config.js';
import messageStatusHandler from '../api/message-status.js';
import messagesHandler from '../api/messages.js';

const LOCAL_DB = path.resolve(process.cwd(), '.local-queue.json');

interface MockRes {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
  res: VercelResponse;
}

function createMockRes(): MockRes {
  const state: MockRes = {
    statusCode: 200,
    headers: {},
    body: '',
    res: null as unknown as VercelResponse,
  };

  const resObj = {
    status(code: number) {
      state.statusCode = code;
      return resObj;
    },
    setHeader(key: string, value: string) {
      state.headers[key.toLowerCase()] = String(value);
      return resObj;
    },
    send(payload: unknown) {
      state.body = typeof payload === 'string' ? payload : JSON.stringify(payload);
      return resObj;
    },
    json(payload: unknown) {
      state.body = JSON.stringify(payload);
      return resObj;
    },
  };

  state.res = resObj as unknown as VercelResponse;
  return state;
}

function createMockReq(opts: {
  method: string;
  body?: unknown;
  headers?: Record<string, string>;
  query?: Record<string, string>;
}): VercelRequest {
  return {
    method: opts.method,
    body: opts.body,
    headers: opts.headers || {},
    query: opts.query || {},
    socket: { remoteAddress: '127.0.0.1' },
  } as unknown as VercelRequest;
}

describe('API handlers end-to-end with local store', () => {
  beforeEach(async () => {
    process.env.AGENT_SECRET = 'test-secret-123';
    process.env.RECIPIENT_NAME = 'Rav';
    process.env.RATE_LIMIT_MAX = '2';
    process.env.RATE_LIMIT_WINDOW_SECONDS = '60';
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    await fs.rm(LOCAL_DB, { force: true });
  });

  afterEach(async () => {
    await fs.rm(LOCAL_DB, { force: true });
  });

  it('creates anonymous message, enforces auth, polls, acks, and updates status', async () => {
    // 1. Submit anonymous message (no name -> defaults to Anonymous)
    const postRes = createMockRes();
    await messagesHandler(
      createMockReq({
        method: 'POST',
        body: { message: 'Hello thermal world!' },
        headers: { 'x-forwarded-for': '10.0.0.1' },
      }),
      postRes.res,
    );

    expect(postRes.statusCode).toBe(201);
    const created = JSON.parse(postRes.body);
    expect(created.name).toBe('Anonymous');
    expect(created.status).toBe('queued');

    // 2. Unauthorized agent poll fails
    const badPoll = createMockRes();
    await pollHandler(
      createMockReq({
        method: 'POST',
        body: { paused: false },
        headers: { authorization: 'Bearer wrong' },
      }),
      badPoll.res,
    );
    expect(badPoll.statusCode).toBe(401);

    // 3. Authorized agent poll returns queued message & sets online status
    const goodPoll = createMockRes();
    await pollHandler(
      createMockReq({
        method: 'POST',
        body: { paused: false },
        headers: { authorization: 'Bearer test-secret-123' },
      }),
      goodPoll.res,
    );
    expect(goodPoll.statusCode).toBe(200);
    const pollData = JSON.parse(goodPoll.body);
    expect(pollData.messages).toHaveLength(1);
    expect(pollData.messages[0].id).toBe(created.id);

    // 4. Config reflects printerOnline = true and queueCount = 1
    const cfgRes = createMockRes();
    await configHandler(createMockReq({ method: 'GET' }), cfgRes.res);
    expect(cfgRes.statusCode).toBe(200);
    const cfg = JSON.parse(cfgRes.body);
    expect(cfg.printerOnline).toBe(true);
    expect(cfg.queueCount).toBe(1);

    // 5. Ack marks message printed and clears queueCount back to 0
    const ackRes = createMockRes();
    await ackHandler(
      createMockReq({
        method: 'POST',
        body: { id: created.id },
        headers: { authorization: 'Bearer test-secret-123' },
      }),
      ackRes.res,
    );
    expect(ackRes.statusCode).toBe(200);

    const cfgAfterAck = createMockRes();
    await configHandler(createMockReq({ method: 'GET' }), cfgAfterAck.res);
    expect(JSON.parse(cfgAfterAck.body).queueCount).toBe(0);

    // 6. Message status endpoint returns printed
    const statusRes = createMockRes();
    await messageStatusHandler(
      createMockReq({ method: 'GET', query: { id: created.id } }),
      statusRes.res,
    );
    expect(statusRes.statusCode).toBe(200);
    expect(JSON.parse(statusRes.body).status).toBe('printed');
  });

  it('enforces per-IP rate limiting', async () => {
    for (let i = 0; i < 2; i += 1) {
      const res = createMockRes();
      await messagesHandler(
        createMockReq({
          method: 'POST',
          body: { message: `Msg ${i}`, name: 'Tester' },
          headers: { 'x-forwarded-for': '10.0.0.99' },
        }),
        res.res,
      );
      expect(res.statusCode).toBe(201);
    }

    const blocked = createMockRes();
    await messagesHandler(
      createMockReq({
        method: 'POST',
        body: { message: 'Msg 3' },
        headers: { 'x-forwarded-for': '10.0.0.99' },
      }),
      blocked.res,
    );
    expect(blocked.statusCode).toBe(429);
  });
});
