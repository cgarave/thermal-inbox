import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Redis } from '@upstash/redis';
import type { AgentStatus, ReceiptMessage } from './types.js';

const QUEUE_KEY = 'ambrocia:queue';
const MSG_KEY_PREFIX = 'ambrocia:msg:';
const AGENT_STATUS_KEY = 'ambrocia:agent:status';
const RATE_LIMIT_PREFIX = 'ambrocia:rl:';

const AGENT_TTL_SECONDS = 45;
const MESSAGE_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export interface MessageStore {
  enqueueMessage(msg: ReceiptMessage): Promise<void>;
  getMessage(id: string): Promise<ReceiptMessage | null>;
  getQueueCount(): Promise<number>;
  peekQueue(limit?: number): Promise<ReceiptMessage[]>;
  ackMessage(id: string): Promise<ReceiptMessage | null>;
  heartbeat(paused: boolean): Promise<void>;
  getAgentStatus(): Promise<AgentStatus>;
  checkRateLimit(ip: string, maxRequests: number, windowSeconds: number): Promise<RateLimitResult>;
}

class UpstashStore implements MessageStore {
  private redis: Redis;

  constructor(url: string, token: string) {
    this.redis = new Redis({ url, token });
  }

  async enqueueMessage(msg: ReceiptMessage): Promise<void> {
    const key = `${MSG_KEY_PREFIX}${msg.id}`;
    await this.redis
      .pipeline()
      .set(key, JSON.stringify(msg), { ex: MESSAGE_TTL_SECONDS })
      .rpush(QUEUE_KEY, msg.id)
      .exec();
  }

  async getMessage(id: string): Promise<ReceiptMessage | null> {
    const raw = await this.redis.get<string | ReceiptMessage>(`${MSG_KEY_PREFIX}${id}`);
    if (!raw) return null;
    return typeof raw === 'string' ? (JSON.parse(raw) as ReceiptMessage) : raw;
  }

  async getQueueCount(): Promise<number> {
    const count = await this.redis.llen(QUEUE_KEY);
    return Number(count) || 0;
  }

  async peekQueue(limit = 5): Promise<ReceiptMessage[]> {
    const ids = await this.redis.lrange<string>(QUEUE_KEY, 0, Math.max(0, limit - 1));
    if (!ids || ids.length === 0) return [];

    const results: ReceiptMessage[] = [];
    for (const id of ids) {
      const msg = await this.getMessage(id);
      if (msg && msg.status === 'queued') {
        results.push(msg);
      } else {
        // Clean up expired or already-printed stale IDs
        await this.redis.lrem(QUEUE_KEY, 0, id);
      }
    }
    return results;
  }

  async ackMessage(id: string): Promise<ReceiptMessage | null> {
    const existing = await this.getMessage(id);
    if (!existing) {
      await this.redis.lrem(QUEUE_KEY, 0, id);
      return null;
    }

    const updated: ReceiptMessage = {
      ...existing,
      status: 'printed',
      printedAt: existing.printedAt ?? Date.now(),
    };

    await this.redis
      .pipeline()
      .set(`${MSG_KEY_PREFIX}${id}`, JSON.stringify(updated), { ex: MESSAGE_TTL_SECONDS })
      .lrem(QUEUE_KEY, 0, id)
      .exec();

    return updated;
  }

  async heartbeat(paused: boolean): Promise<void> {
    const status: AgentStatus = {
      online: true,
      paused,
      lastSeenAt: Date.now(),
    };
    await this.redis.set(AGENT_STATUS_KEY, JSON.stringify(status), { ex: AGENT_TTL_SECONDS });
  }

  async getAgentStatus(): Promise<AgentStatus> {
    const raw = await this.redis.get<string | AgentStatus>(AGENT_STATUS_KEY);
    if (!raw) {
      return { online: false, paused: false, lastSeenAt: null };
    }
    const parsed = typeof raw === 'string' ? (JSON.parse(raw) as AgentStatus) : raw;
    const isFresh =
      parsed.lastSeenAt !== null && Date.now() - parsed.lastSeenAt <= AGENT_TTL_SECONDS * 1000;
    return {
      online: isFresh,
      paused: isFresh ? Boolean(parsed.paused) : false,
      lastSeenAt: parsed.lastSeenAt,
    };
  }

  async checkRateLimit(
    ip: string,
    maxRequests: number,
    windowSeconds: number,
  ): Promise<RateLimitResult> {
    const ipHash = crypto.createHash('sha256').update(ip).digest('hex').slice(0, 16);
    const key = `${RATE_LIMIT_PREFIX}${ipHash}`;
    const count = await this.redis.incr(key);
    if (count === 1) {
      await this.redis.expire(key, windowSeconds);
    }
    if (count > maxRequests) {
      const ttl = await this.redis.ttl(key);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: ttl > 0 ? ttl : windowSeconds,
      };
    }
    return {
      allowed: true,
      remaining: Math.max(0, maxRequests - count),
      retryAfterSeconds: 0,
    };
  }
}

interface LocalDbShape {
  queue: string[];
  messages: Record<string, ReceiptMessage>;
  agentStatus: AgentStatus;
  rateLimits: Record<string, { count: number; resetAt: number }>;
}

/**
 * File-backed local store for `npm run dev` when Upstash Redis is not configured yet.
 */
class LocalFileStore implements MessageStore {
  private filePath: string;

  constructor(filePath = path.resolve(process.cwd(), '.local-queue.json')) {
    this.filePath = filePath;
  }

  private async readDb(): Promise<LocalDbShape> {
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      return JSON.parse(raw) as LocalDbShape;
    } catch {
      return {
        queue: [],
        messages: {},
        agentStatus: { online: false, paused: false, lastSeenAt: null },
        rateLimits: {},
      };
    }
  }

  private async writeDb(db: LocalDbShape): Promise<void> {
    const tmp = `${this.filePath}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(db, null, 2), 'utf8');
    await fs.rename(tmp, this.filePath);
  }

  async enqueueMessage(msg: ReceiptMessage): Promise<void> {
    const db = await this.readDb();
    db.messages[msg.id] = msg;
    db.queue.push(msg.id);
    await this.writeDb(db);
  }

  async getMessage(id: string): Promise<ReceiptMessage | null> {
    const db = await this.readDb();
    return db.messages[id] ?? null;
  }

  async getQueueCount(): Promise<number> {
    const db = await this.readDb();
    return db.queue.filter((id) => db.messages[id]?.status === 'queued').length;
  }

  async peekQueue(limit = 5): Promise<ReceiptMessage[]> {
    const db = await this.readDb();
    const out: ReceiptMessage[] = [];
    for (const id of db.queue) {
      const msg = db.messages[id];
      if (msg && msg.status === 'queued') {
        out.push(msg);
        if (out.length >= limit) break;
      }
    }
    return out;
  }

  async ackMessage(id: string): Promise<ReceiptMessage | null> {
    const db = await this.readDb();
    const msg = db.messages[id];
    db.queue = db.queue.filter((qid) => qid !== id);
    if (!msg) {
      await this.writeDb(db);
      return null;
    }
    const updated: ReceiptMessage = {
      ...msg,
      status: 'printed',
      printedAt: msg.printedAt ?? Date.now(),
    };
    db.messages[id] = updated;
    await this.writeDb(db);
    return updated;
  }

  async heartbeat(paused: boolean): Promise<void> {
    const db = await this.readDb();
    db.agentStatus = {
      online: true,
      paused,
      lastSeenAt: Date.now(),
    };
    await this.writeDb(db);
  }

  async getAgentStatus(): Promise<AgentStatus> {
    const db = await this.readDb();
    const lastSeen = db.agentStatus.lastSeenAt;
    const isFresh = lastSeen !== null && Date.now() - lastSeen <= AGENT_TTL_SECONDS * 1000;
    return {
      online: isFresh,
      paused: isFresh ? db.agentStatus.paused : false,
      lastSeenAt: lastSeen,
    };
  }

  async checkRateLimit(
    ip: string,
    maxRequests: number,
    windowSeconds: number,
  ): Promise<RateLimitResult> {
    const db = await this.readDb();
    const now = Date.now();
    const ipHash = crypto.createHash('sha256').update(ip).digest('hex').slice(0, 16);
    const entry = db.rateLimits[ipHash];

    if (!entry || now >= entry.resetAt) {
      db.rateLimits[ipHash] = { count: 1, resetAt: now + windowSeconds * 1000 };
      await this.writeDb(db);
      return { allowed: true, remaining: Math.max(0, maxRequests - 1), retryAfterSeconds: 0 };
    }

    entry.count += 1;
    await this.writeDb(db);

    if (entry.count > maxRequests) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
      };
    }

    return {
      allowed: true,
      remaining: Math.max(0, maxRequests - entry.count),
      retryAfterSeconds: 0,
    };
  }
}

let cachedStore: MessageStore | null = null;

export function getStore(): MessageStore {
  if (cachedStore) return cachedStore;

  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();

  if (url && token) {
    cachedStore = new UpstashStore(url, token);
    return cachedStore;
  }

  if (process.env.VERCEL) {
    throw new Error(
      'UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN must be configured on Vercel.',
    );
  }

  cachedStore = new LocalFileStore();
  return cachedStore;
}
