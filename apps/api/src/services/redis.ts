import { Redis as IORedis, type RedisOptions } from 'ioredis';
import type { RedisState } from '@krikbuzz/shared';
import { getRedisConfig } from '../config.js';
import { computeBackoffDelayMs } from '../db/connection.js';
import { logger } from '../logger.js';

export interface RedisStatusSnapshot {
  state: RedisState;
  configured: boolean;
  pubsub: 'disabled' | 'active' | 'inactive';
  lastLatencyMs: number | null;
  reconnectCount: number;
  errorCount: number;
  lastErrorCode: string | null;
}

export interface RateLimitCounterResult {
  count: number;
  ttlMs: number;
}

export interface DistributedAiSlotResult {
  status: 'acquired' | 'circuit_open' | 'wait' | 'busy' | 'unavailable';
  waitMs: number;
  circuitReason?: string;
}

export interface SharedAiCircuitRecord {
  openUntil: number;
  reason: string;
}

export interface RedisAdapter {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  ping(): Promise<void>;
  isReady(): boolean;
  publish(channel: string, message: string): Promise<number>;
  subscribe(channel: string, onMessage: (channel: string, message: string) => void): Promise<void>;
  unsubscribe(channel: string): Promise<void>;
  incrementWindow(key: string, windowMs: number): Promise<RateLimitCounterResult>;
  acquireLease(key: string, ownerId: string, ttlMs: number): Promise<boolean>;
  acquireFencedLease(
    leaseKey: string,
    fenceKey: string,
    ownerId: string,
    ttlMs: number,
  ): Promise<{ acquired: boolean; fencingToken: number | null }>;
  renewLease(key: string, expectedValue: string, ttlMs: number): Promise<boolean>;
  releaseLease(key: string, expectedValue: string): Promise<boolean>;
  inspectLease(key: string): Promise<{ ownerId: string | null; fencingToken: number | null; ttlMs: number }>;
  tryAcquireAiSlot(params: {
    now: number;
    globalConcurrency: number;
    minIntervalMs: number;
    leaseToken: string;
    leaseTtlMs: number;
    model?: string;
  }): Promise<DistributedAiSlotResult>;
  releaseAiSlot(leaseToken: string): Promise<void>;
  getSharedAiCircuit(now: number, model?: string): Promise<SharedAiCircuitRecord | null>;
  setSharedAiCircuit(openUntil: number, reason: string, now: number, model?: string): Promise<void>;
  clearSharedAiCircuit(model?: string): Promise<void>;
}

const LUA_INCR_WINDOW = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
else
  local ttl = redis.call('PTTL', KEYS[1])
  if ttl < 0 then
    redis.call('PEXPIRE', KEYS[1], ARGV[1])
  end
end
local ttl = redis.call('PTTL', KEYS[1])
return { current, ttl }
`;

const LUA_ACQUIRE_FENCED_LEASE = `
if redis.call('EXISTS', KEYS[1]) == 1 then
  return { 0, 0 }
end
local token = redis.call('INCR', KEYS[2])
local payload = ARGV[1] .. '|' .. tostring(token)
local ok = redis.call('SET', KEYS[1], payload, 'PX', ARGV[2], 'NX')
if not ok then
  return { 0, 0 }
end
return { 1, token }
`;

const LUA_RENEW_LEASE = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('PEXPIRE', KEYS[1], ARGV[2])
end
return 0
`;

const LUA_RELEASE_LEASE = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

// Atomic AI coordination script across instances:
// KEYS: [1]=circuitKey, [2]=nextAtKey, [3]=leasesZsetKey
// ARGV: [1]=nowMs, [2]=globalConcurrency, [3]=minIntervalMs, [4]=leaseToken, [5]=leaseExpiresAtMs
const LUA_ACQUIRE_AI_SLOT = `
local circuitRaw = redis.call('GET', KEYS[1])
if circuitRaw then
  local sep = string.find(circuitRaw, '|', 1, true)
  local openUntil = tonumber(sep and string.sub(circuitRaw, 1, sep - 1) or circuitRaw) or 0
  local reason = sep and string.sub(circuitRaw, sep + 1) or 'unknown'
  local nowMs = tonumber(ARGV[1])
  if openUntil > nowMs then
    return { 'circuit_open', tostring(openUntil - nowMs), reason }
  end
  redis.call('DEL', KEYS[1])
end

local nowMs = tonumber(ARGV[1])
local maxConc = tonumber(ARGV[2])
local minInterval = tonumber(ARGV[3])
local leaseToken = ARGV[4]
local leaseExpiresAt = tonumber(ARGV[5])

redis.call('ZREMRANGEBYSCORE', KEYS[3], '-inf', nowMs)
local activeCount = redis.call('ZCARD', KEYS[3])
if activeCount >= maxConc then
  return { 'busy', '25', '' }
end

local nextAt = tonumber(redis.call('GET', KEYS[2]) or '0')
if nextAt > nowMs then
  return { 'wait', tostring(nextAt - nowMs), '' }
end

redis.call('ZADD', KEYS[3], leaseExpiresAt, leaseToken)
redis.call('PEXPIRE', KEYS[3], math.max(5000, (leaseExpiresAt - nowMs) + 5000))
if minInterval > 0 then
  redis.call('SET', KEYS[2], tostring(nowMs + minInterval), 'PX', math.max(5000, minInterval + 5000))
end
return { 'acquired', '0', '' }
`;

const AI_CIRCUIT_KEY = 'krikbuzz:ai:circuit';
const AI_NEXT_AT_KEY = 'krikbuzz:ai:next_at';
const AI_LEASES_KEY = 'krikbuzz:ai:active_leases';

function aiCircuitKey(model?: string): string {
  return model ? `${AI_CIRCUIT_KEY}:${model}` : AI_CIRCUIT_KEY;
}

class IoRedisAdapter implements RedisAdapter {
  private readonly url: string;
  private readonly connectTimeoutMs: number;
  private readonly commandTimeoutMs: number;
  private readonly maxReconnectAttempts: number;
  private readonly onEvent: (event: 'ready' | 'reconnecting' | 'error' | 'close', errCode?: string) => void;

  private cmdClient: IORedis | null = null;
  private pubClient: IORedis | null = null;
  private subClient: IORedis | null = null;
  private messageHandlers = new Map<string, (channel: string, message: string) => void>();
  private subListenerAttached = false;

  constructor(
    url: string,
    opts: {
      connectTimeoutMs: number;
      commandTimeoutMs: number;
      maxReconnectAttempts: number;
      onEvent: (event: 'ready' | 'reconnecting' | 'error' | 'close', errCode?: string) => void;
    },
  ) {
    this.url = url;
    this.connectTimeoutMs = opts.connectTimeoutMs;
    this.commandTimeoutMs = opts.commandTimeoutMs;
    this.maxReconnectAttempts = opts.maxReconnectAttempts;
    this.onEvent = opts.onEvent;
  }

  private buildOptions(isSubscriber: boolean): RedisOptions {
    return {
      lazyConnect: true,
      connectTimeout: this.connectTimeoutMs,
      ...(isSubscriber ? {} : { commandTimeout: this.commandTimeoutMs }),
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      retryStrategy: (attempt) => {
        if (attempt > this.maxReconnectAttempts) {
          logger.error(
            { attempt, maxAttempts: this.maxReconnectAttempts },
            'Redis reconnection stopped after reaching bounded attempt limit',
          );
          return null;
        }
        const delayMs = computeBackoffDelayMs(attempt, 500, 15_000);
        this.onEvent('reconnecting');
        return delayMs;
      },
    };
  }

  private wireClientEvents(client: IORedis, role: 'cmd' | 'pub' | 'sub'): void {
    client.on('ready', () => {
      if (role === 'cmd') {
        this.onEvent('ready');
      }
    });
    client.on('close', () => {
      if (role === 'cmd') {
        this.onEvent('close');
      }
    });
    client.on('error', (error: unknown) => {
      const code =
        error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
          ? error.code
          : error instanceof Error
            ? error.name
            : 'RedisError';
      this.onEvent('error', code);
      logger.warn({ role, code }, 'Redis client error');
    });
  }

  async connect(): Promise<void> {
    if (!this.cmdClient) {
      this.cmdClient = new IORedis(this.url, this.buildOptions(false));
      this.pubClient = new IORedis(this.url, this.buildOptions(false));
      this.subClient = new IORedis(this.url, this.buildOptions(true));
      this.wireClientEvents(this.cmdClient, 'cmd');
      this.wireClientEvents(this.pubClient, 'pub');
      this.wireClientEvents(this.subClient, 'sub');
    }

    await Promise.all([
      this.cmdClient.connect(),
      this.pubClient!.connect(),
      this.subClient!.connect(),
    ]);
  }

  async disconnect(): Promise<void> {
    const clients = [this.subClient, this.pubClient, this.cmdClient];
    this.subClient = null;
    this.pubClient = null;
    this.cmdClient = null;
    this.subListenerAttached = false;
    this.messageHandlers.clear();

    await Promise.all(
      clients.map(async (c) => {
        if (!c) return;
        try {
          await c.quit();
        } catch {
          c.disconnect();
        }
      }),
    );
  }

  isReady(): boolean {
    return (
      this.cmdClient?.status === 'ready' &&
      this.pubClient?.status === 'ready' &&
      this.subClient?.status === 'ready'
    );
  }

  async ping(): Promise<void> {
    if (!this.cmdClient) throw new Error('Redis client not initialized');
    await this.cmdClient.ping();
  }

  async publish(channel: string, message: string): Promise<number> {
    if (!this.pubClient || this.pubClient.status !== 'ready') {
      throw new Error('Redis pub client unavailable');
    }
    return this.pubClient.publish(channel, message);
  }

  async subscribe(
    channel: string,
    onMessage: (channel: string, message: string) => void,
  ): Promise<void> {
    if (!this.subClient) throw new Error('Redis sub client unavailable');
    this.messageHandlers.set(channel, onMessage);
    if (!this.subListenerAttached) {
      this.subListenerAttached = true;
      this.subClient.on('message', (ch: string, msg: string) => {
        this.messageHandlers.get(ch)?.(ch, msg);
      });
    }
    await this.subClient.subscribe(channel);
  }

  async unsubscribe(channel: string): Promise<void> {
    this.messageHandlers.delete(channel);
    if (this.subClient && this.subClient.status === 'ready') {
      await this.subClient.unsubscribe(channel);
    }
  }

  async incrementWindow(key: string, windowMs: number): Promise<RateLimitCounterResult> {
    if (!this.cmdClient || this.cmdClient.status !== 'ready') {
      throw new Error('Redis command client unavailable');
    }
    const raw = (await this.cmdClient.eval(LUA_INCR_WINDOW, 1, key, String(windowMs))) as [
      number,
      number,
    ];
    return {
      count: Number(raw[0]),
      ttlMs: Math.max(0, Number(raw[1])),
    };
  }

  async acquireLease(key: string, ownerId: string, ttlMs: number): Promise<boolean> {
    if (!this.cmdClient || this.cmdClient.status !== 'ready') {
      throw new Error('Redis command client unavailable');
    }
    const res = await this.cmdClient.set(key, ownerId, 'PX', ttlMs, 'NX');
    return res === 'OK';
  }

  async acquireFencedLease(
    leaseKey: string,
    fenceKey: string,
    ownerId: string,
    ttlMs: number,
  ): Promise<{ acquired: boolean; fencingToken: number | null }> {
    if (!this.cmdClient || this.cmdClient.status !== 'ready') {
      throw new Error('Redis command client unavailable');
    }
    const raw = (await this.cmdClient.eval(
      LUA_ACQUIRE_FENCED_LEASE,
      2,
      leaseKey,
      fenceKey,
      ownerId,
      String(ttlMs),
    )) as [number, number];
    const acquired = Number(raw[0]) === 1;
    const token = Number(raw[1]);
    return {
      acquired,
      fencingToken: acquired && Number.isFinite(token) ? token : null,
    };
  }

  async renewLease(key: string, ownerId: string, ttlMs: number): Promise<boolean> {
    if (!this.cmdClient || this.cmdClient.status !== 'ready') {
      throw new Error('Redis command client unavailable');
    }
    const res = await this.cmdClient.eval(LUA_RENEW_LEASE, 1, key, ownerId, String(ttlMs));
    return Number(res) === 1;
  }

  async releaseLease(key: string, ownerId: string): Promise<boolean> {
    if (!this.cmdClient || this.cmdClient.status !== 'ready') {
      throw new Error('Redis command client unavailable');
    }
    const res = await this.cmdClient.eval(LUA_RELEASE_LEASE, 1, key, ownerId);
    return Number(res) === 1;
  }

  async inspectLease(
    key: string,
  ): Promise<{ ownerId: string | null; fencingToken: number | null; ttlMs: number }> {
    if (!this.cmdClient || this.cmdClient.status !== 'ready') {
      throw new Error('Redis command client unavailable');
    }
    const [raw, ttl] = await Promise.all([this.cmdClient.get(key), this.cmdClient.pttl(key)]);
    if (!raw) {
      return { ownerId: null, fencingToken: null, ttlMs: 0 };
    }
    const sep = raw.lastIndexOf('|');
    if (sep > 0) {
      const parsedToken = Number(raw.slice(sep + 1));
      return {
        ownerId: raw.slice(0, sep),
        fencingToken: Number.isFinite(parsedToken) ? parsedToken : null,
        ttlMs: ttl > 0 ? ttl : 0,
      };
    }
    return {
      ownerId: raw,
      fencingToken: null,
      ttlMs: ttl > 0 ? ttl : 0,
    };
  }

  async tryAcquireAiSlot(params: {
    now: number;
    globalConcurrency: number;
    minIntervalMs: number;
    leaseToken: string;
    leaseTtlMs: number;
    model?: string;
  }): Promise<DistributedAiSlotResult> {
    if (!this.cmdClient || this.cmdClient.status !== 'ready') {
      return { status: 'unavailable', waitMs: 0 };
    }
    const raw = (await this.cmdClient.eval(
      LUA_ACQUIRE_AI_SLOT,
      3,
      aiCircuitKey(params.model),
      AI_NEXT_AT_KEY,
      AI_LEASES_KEY,
      String(params.now),
      String(params.globalConcurrency),
      String(params.minIntervalMs),
      params.leaseToken,
      String(params.now + params.leaseTtlMs),
    )) as [string, string, string];

    const status = raw[0] as DistributedAiSlotResult['status'];
    return {
      status,
      waitMs: Number(raw[1]) || 0,
      ...(raw[2] ? { circuitReason: raw[2] } : {}),
    };
  }

  async releaseAiSlot(leaseToken: string): Promise<void> {
    if (!this.cmdClient || this.cmdClient.status !== 'ready') return;
    await this.cmdClient.zrem(AI_LEASES_KEY, leaseToken);
  }

  async getSharedAiCircuit(now: number, model?: string): Promise<SharedAiCircuitRecord | null> {
    if (!this.cmdClient || this.cmdClient.status !== 'ready') return null;
    const raw = await this.cmdClient.get(aiCircuitKey(model));
    if (!raw) return null;
    const sep = raw.indexOf('|');
    const openUntil = Number(sep >= 0 ? raw.slice(0, sep) : raw);
    const reason = sep >= 0 ? raw.slice(sep + 1) : 'unknown';
    if (!Number.isFinite(openUntil) || openUntil <= now) {
      return null;
    }
    return { openUntil, reason };
  }

  async setSharedAiCircuit(
    openUntil: number,
    reason: string,
    now: number,
    model?: string,
  ): Promise<void> {
    if (!this.cmdClient || this.cmdClient.status !== 'ready') return;
    const ttlMs = Math.max(100, openUntil - now);
    await this.cmdClient.set(aiCircuitKey(model), `${openUntil}|${reason}`, 'PX', ttlMs);
  }

  async clearSharedAiCircuit(model?: string): Promise<void> {
    if (!this.cmdClient || this.cmdClient.status !== 'ready') return;
    await this.cmdClient.del(aiCircuitKey(model));
  }
}

/**
 * Isolated in-memory shared Redis broker for deterministic unit & multi-instance tests
 * without requiring a running local Redis server.
 */
export class InMemoryRedisCluster {
  private kv = new Map<string, { value: string; expiresAt: number | null }>();
  private counters = new Map<string, { count: number; expiresAt: number | null }>();
  private zsets = new Map<string, Map<string, number>>();
  private subscribers = new Map<string, Set<(channel: string, message: string) => void>>();
  private down = false;
  private nowOffsetMs = 0;

  now(): number {
    return Date.now() + this.nowOffsetMs;
  }

  advanceTime(ms: number): void {
    this.nowOffsetMs += ms;
  }

  setDown(isDown: boolean): void {
    this.down = isDown;
  }

  isDown(): boolean {
    return this.down;
  }

  private pruneKey(key: string): void {
    const entry = this.kv.get(key);
    if (entry && entry.expiresAt !== null && entry.expiresAt <= this.now()) {
      this.kv.delete(key);
    }
    const counter = this.counters.get(key);
    if (counter && counter.expiresAt !== null && counter.expiresAt <= this.now()) {
      this.counters.delete(key);
    }
  }

  incrementWindow(key: string, windowMs: number): RateLimitCounterResult {
    if (this.down) throw new Error('Simulated Redis unavailable');
    this.pruneKey(key);
    const now = this.now();
    const existing = this.counters.get(key);
    if (!existing) {
      const expiresAt = now + windowMs;
      this.counters.set(key, { count: 1, expiresAt });
      return { count: 1, ttlMs: windowMs };
    }
    existing.count += 1;
    const ttlMs = existing.expiresAt ? Math.max(0, existing.expiresAt - now) : 0;
    return { count: existing.count, ttlMs };
  }

  acquireLease(key: string, ownerId: string, ttlMs: number): boolean {
    if (this.down) throw new Error('Simulated Redis unavailable');
    this.pruneKey(key);
    if (this.kv.has(key)) return false;
    this.kv.set(key, { value: ownerId, expiresAt: this.now() + ttlMs });
    return true;
  }

  acquireFencedLease(
    leaseKey: string,
    fenceKey: string,
    ownerId: string,
    ttlMs: number,
  ): { acquired: boolean; fencingToken: number | null } {
    if (this.down) throw new Error('Simulated Redis unavailable');
    this.pruneKey(leaseKey);
    if (this.kv.has(leaseKey)) {
      return { acquired: false, fencingToken: null };
    }
    const existingFence = this.kv.get(fenceKey);
    const nextToken = (existingFence ? Number(existingFence.value) : 0) + 1;
    this.kv.set(fenceKey, { value: String(nextToken), expiresAt: null });
    this.kv.set(leaseKey, {
      value: `${ownerId}|${nextToken}`,
      expiresAt: this.now() + ttlMs,
    });
    return { acquired: true, fencingToken: nextToken };
  }

  renewLease(key: string, ownerId: string, ttlMs: number): boolean {
    if (this.down) throw new Error('Simulated Redis unavailable');
    this.pruneKey(key);
    const current = this.kv.get(key);
    if (!current || current.value !== ownerId) return false;
    current.expiresAt = this.now() + ttlMs;
    return true;
  }

  releaseLease(key: string, ownerId: string): boolean {
    if (this.down) throw new Error('Simulated Redis unavailable');
    this.pruneKey(key);
    const current = this.kv.get(key);
    if (!current || current.value !== ownerId) return false;
    this.kv.delete(key);
    return true;
  }

  inspectLease(
    key: string,
  ): { ownerId: string | null; fencingToken: number | null; ttlMs: number } {
    if (this.down) throw new Error('Simulated Redis unavailable');
    this.pruneKey(key);
    const current = this.kv.get(key);
    if (!current) return { ownerId: null, fencingToken: null, ttlMs: 0 };
    const ttlMs = current.expiresAt !== null ? Math.max(0, current.expiresAt - this.now()) : 0;
    const sep = current.value.lastIndexOf('|');
    if (sep > 0) {
      const token = Number(current.value.slice(sep + 1));
      return {
        ownerId: current.value.slice(0, sep),
        fencingToken: Number.isFinite(token) ? token : null,
        ttlMs,
      };
    }
    return {
      ownerId: current.value,
      fencingToken: null,
      ttlMs,
    };
  }

  tryAcquireAiSlot(params: {
    now: number;
    globalConcurrency: number;
    minIntervalMs: number;
    leaseToken: string;
    leaseTtlMs: number;
    model?: string;
  }): DistributedAiSlotResult {
    if (this.down) return { status: 'unavailable', waitMs: 0 };
    const effectiveNow = Math.max(params.now, this.now());
    const circuit = this.getSharedAiCircuit(effectiveNow, params.model);
    if (circuit) {
      return {
        status: 'circuit_open',
        waitMs: circuit.openUntil - effectiveNow,
        circuitReason: circuit.reason,
      };
    }

    let zset = this.zsets.get(AI_LEASES_KEY);
    if (!zset) {
      zset = new Map();
      this.zsets.set(AI_LEASES_KEY, zset);
    }
    for (const [token, expiresAt] of [...zset.entries()]) {
      if (expiresAt <= effectiveNow) zset.delete(token);
    }
    if (zset.size >= params.globalConcurrency) {
      return { status: 'busy', waitMs: 25 };
    }

    this.pruneKey(AI_NEXT_AT_KEY);
    const nextAtEntry = this.kv.get(AI_NEXT_AT_KEY);
    const nextAt = nextAtEntry ? Number(nextAtEntry.value) : 0;
    if (nextAt > effectiveNow) {
      return { status: 'wait', waitMs: nextAt - effectiveNow };
    }

    zset.set(params.leaseToken, effectiveNow + params.leaseTtlMs);
    if (params.minIntervalMs > 0) {
      this.kv.set(AI_NEXT_AT_KEY, {
        value: String(effectiveNow + params.minIntervalMs),
        expiresAt: effectiveNow + Math.max(5000, params.minIntervalMs + 5000),
      });
    }
    return { status: 'acquired', waitMs: 0 };
  }

  releaseAiSlot(leaseToken: string): void {
    this.zsets.get(AI_LEASES_KEY)?.delete(leaseToken);
  }

  getSharedAiCircuit(now: number, model?: string): SharedAiCircuitRecord | null {
    if (this.down) return null;
    const key = aiCircuitKey(model);
    this.pruneKey(key);
    const entry = this.kv.get(key);
    if (!entry) return null;
    const sep = entry.value.indexOf('|');
    const openUntil = Number(sep >= 0 ? entry.value.slice(0, sep) : entry.value);
    const reason = sep >= 0 ? entry.value.slice(sep + 1) : 'unknown';
    if (!Number.isFinite(openUntil) || openUntil <= now) {
      this.kv.delete(key);
      return null;
    }
    return { openUntil, reason };
  }

  setSharedAiCircuit(openUntil: number, reason: string, now: number, model?: string): void {
    if (this.down) return;
    this.kv.set(aiCircuitKey(model), {
      value: `${openUntil}|${reason}`,
      expiresAt: now + Math.max(100, openUntil - now),
    });
  }

  clearSharedAiCircuit(model?: string): void {
    this.kv.delete(aiCircuitKey(model));
  }

  subscribe(channel: string, handler: (channel: string, msg: string) => void): void {
    let set = this.subscribers.get(channel);
    if (!set) {
      set = new Set();
      this.subscribers.set(channel, set);
    }
    set.add(handler);
  }

  unsubscribe(channel: string, handler: (channel: string, msg: string) => void): void {
    this.subscribers.get(channel)?.delete(handler);
  }

  publish(channel: string, message: string): number {
    if (this.down) throw new Error('Simulated Redis unavailable');
    const set = this.subscribers.get(channel);
    if (!set || set.size === 0) return 0;
    const count = set.size;
    queueMicrotask(() => {
      if (this.down) return;
      for (const handler of [...set]) {
        try {
          handler(channel, message);
        } catch {
          // Ignore subscriber errors inside mock bus.
        }
      }
    });
    return count;
  }

  createAdapter(): RedisAdapter {
    let connected = false;
    const localHandlers = new Map<string, (ch: string, msg: string) => void>();

    return {
      connect: async () => {
        if (this.isDown()) throw new Error('Simulated Redis connection failed');
        connected = true;
      },
      disconnect: async () => {
        for (const [ch, h] of localHandlers.entries()) {
          this.unsubscribe(ch, h);
        }
        localHandlers.clear();
        connected = false;
      },
      isReady: () => connected && !this.isDown(),
      ping: async () => {
        if (!connected || this.isDown()) throw new Error('Simulated Redis unavailable');
      },
      publish: async (channel, message) => {
        if (!connected || this.isDown()) throw new Error('Simulated Redis unavailable');
        return this.publish(channel, message);
      },
      subscribe: async (channel, onMessage) => {
        if (!connected || this.isDown()) throw new Error('Simulated Redis unavailable');
        const prev = localHandlers.get(channel);
        if (prev) this.unsubscribe(channel, prev);
        localHandlers.set(channel, onMessage);
        this.subscribe(channel, onMessage);
      },
      unsubscribe: async (channel) => {
        const prev = localHandlers.get(channel);
        if (prev) this.unsubscribe(channel, prev);
        localHandlers.delete(channel);
      },
      incrementWindow: async (key, windowMs) => {
        if (!connected) throw new Error('Simulated Redis disconnected');
        return this.incrementWindow(key, windowMs);
      },
      acquireLease: async (key, ownerId, ttlMs) => {
        if (!connected) throw new Error('Simulated Redis disconnected');
        return this.acquireLease(key, ownerId, ttlMs);
      },
      acquireFencedLease: async (leaseKey, fenceKey, ownerId, ttlMs) => {
        if (!connected) throw new Error('Simulated Redis disconnected');
        return this.acquireFencedLease(leaseKey, fenceKey, ownerId, ttlMs);
      },
      renewLease: async (key, ownerId, ttlMs) => {
        if (!connected) throw new Error('Simulated Redis disconnected');
        return this.renewLease(key, ownerId, ttlMs);
      },
      releaseLease: async (key, ownerId) => {
        if (!connected) throw new Error('Simulated Redis disconnected');
        return this.releaseLease(key, ownerId);
      },
      inspectLease: async (key) => {
        if (!connected) throw new Error('Simulated Redis disconnected');
        return this.inspectLease(key);
      },
      tryAcquireAiSlot: async (params) => {
        if (!connected) return { status: 'unavailable', waitMs: 0 };
        return this.tryAcquireAiSlot(params);
      },
      releaseAiSlot: async (leaseToken) => {
        this.releaseAiSlot(leaseToken);
      },
      getSharedAiCircuit: async (now, model) => {
        if (!connected) return null;
        return this.getSharedAiCircuit(now, model);
      },
      setSharedAiCircuit: async (openUntil, reason, now, model) => {
        if (!connected) return;
        this.setSharedAiCircuit(openUntil, reason, now, model);
      },
      clearSharedAiCircuit: async (model) => {
        if (!connected) return;
        this.clearSharedAiCircuit(model);
      },
    };
  }
}

export type RedisAdapterFactory = () => RedisAdapter;

export class RedisService {
  private adapter: RedisAdapter | null = null;
  private adapterFactory: RedisAdapterFactory | null = null;
  private state: RedisState = 'disabled';
  private pubsubActive = false;
  private lastLatencyMs: number | null = null;
  private reconnectCount = 0;
  private errorCount = 0;
  private lastErrorCode: string | null = null;

  setAdapterFactory(factory: RedisAdapterFactory | null): void {
    this.adapterFactory = factory;
  }

  private getConfiguredFlag(): boolean {
    return Boolean(this.adapterFactory || getRedisConfig().url);
  }

  async initialize(): Promise<RedisState> {
    if (this.adapter && this.state === 'connected') {
      return 'connected';
    }

    if (!this.adapterFactory) {
      const cfg = getRedisConfig();
      if (!cfg.url) {
        this.state = 'disabled';
        this.pubsubActive = false;
        return 'disabled';
      }
      this.adapter = new IoRedisAdapter(cfg.url, {
        connectTimeoutMs: cfg.connectTimeoutMs,
        commandTimeoutMs: cfg.commandTimeoutMs,
        maxReconnectAttempts: cfg.maxReconnectAttempts,
        onEvent: (event, errCode) => {
          if (event === 'ready') {
            this.state = 'connected';
            this.lastErrorCode = null;
          } else if (event === 'reconnecting') {
            this.reconnectCount += 1;
            this.state = 'connecting';
          } else if (event === 'error') {
            this.errorCount += 1;
            this.lastErrorCode = errCode ?? 'RedisError';
            if (this.state !== 'disabled') {
              this.state = 'unavailable';
            }
          } else if (event === 'close') {
            if (this.state === 'connected') {
              this.state = 'unavailable';
            }
          }
        },
      });
    } else {
      this.adapter = this.adapterFactory();
    }

    this.state = 'connecting';
    try {
      await this.adapter.connect();
      const t0 = Date.now();
      await this.adapter.ping();
      this.lastLatencyMs = Date.now() - t0;
      this.state = 'connected';
      this.lastErrorCode = null;
      logger.info({ latencyMs: this.lastLatencyMs }, 'Redis connection established');
      return 'connected';
    } catch (error) {
      this.errorCount += 1;
      this.lastErrorCode = error instanceof Error ? error.name : 'RedisError';
      this.state = 'unavailable';
      logger.warn({ error: this.lastErrorCode }, 'Redis unavailable on startup; continuing with graceful fallbacks');
      return 'unavailable';
    }
  }

  async shutdown(): Promise<void> {
    this.pubsubActive = false;
    if (this.adapter) {
      try {
        await this.adapter.disconnect();
      } catch {
        // Ignore shutdown disconnect errors safely.
      }
      this.adapter = null;
    }
    this.state = this.getConfiguredFlag() ? 'unavailable' : 'disabled';
  }

  resetForTests(): void {
    this.adapterFactory = null;
    this.adapter = null;
    this.state = 'disabled';
    this.pubsubActive = false;
    this.lastLatencyMs = null;
    this.reconnectCount = 0;
    this.errorCount = 0;
    this.lastErrorCode = null;
  }

  isConnected(): boolean {
    if (!this.adapter) return false;
    const ready = this.adapter.isReady();
    if (ready && this.state !== 'connected') {
      this.state = 'connected';
    } else if (!ready && this.state === 'connected') {
      this.state = 'unavailable';
    }
    return ready;
  }

  markPubSubActive(active: boolean): void {
    this.pubsubActive = active;
  }

  async ping(): Promise<{ state: RedisState; latencyMs: number | null }> {
    if (!this.getConfiguredFlag() && !this.adapter) {
      this.state = 'disabled';
      return { state: 'disabled', latencyMs: null };
    }
    if (!this.adapter) {
      return { state: this.state, latencyMs: this.lastLatencyMs };
    }
    const t0 = Date.now();
    try {
      await this.adapter.ping();
      this.lastLatencyMs = Date.now() - t0;
      this.state = 'connected';
      return { state: 'connected', latencyMs: this.lastLatencyMs };
    } catch (error) {
      this.errorCount += 1;
      this.lastErrorCode = error instanceof Error ? error.name : 'RedisError';
      this.state = 'unavailable';
      return { state: 'unavailable', latencyMs: null };
    }
  }

  getStatusSnapshot(): RedisStatusSnapshot {
    const configured = this.getConfiguredFlag();
    const state: RedisState = !configured && !this.adapter
      ? 'disabled'
      : this.isConnected()
        ? 'connected'
        : this.state;

    return {
      state,
      configured,
      pubsub: !configured && !this.adapter
        ? 'disabled'
        : this.pubsubActive && state === 'connected'
          ? 'active'
          : 'inactive',
      lastLatencyMs: this.lastLatencyMs,
      reconnectCount: this.reconnectCount,
      errorCount: this.errorCount,
      lastErrorCode: this.lastErrorCode,
    };
  }

  async publish(channel: string, payload: string): Promise<boolean> {
    if (!this.adapter || !this.isConnected()) return false;
    try {
      await this.adapter.publish(channel, payload);
      return true;
    } catch (error) {
      this.errorCount += 1;
      this.lastErrorCode = error instanceof Error ? error.name : 'PublishError';
      return false;
    }
  }

  async subscribe(
    channel: string,
    handler: (channel: string, payload: string) => void,
  ): Promise<boolean> {
    if (!this.adapter || !this.isConnected()) return false;
    try {
      await this.adapter.subscribe(channel, handler);
      this.pubsubActive = true;
      return true;
    } catch (error) {
      this.errorCount += 1;
      this.lastErrorCode = error instanceof Error ? error.name : 'SubscribeError';
      this.pubsubActive = false;
      return false;
    }
  }

  async unsubscribe(channel: string): Promise<void> {
    this.pubsubActive = false;
    if (!this.adapter) return;
    await this.adapter.unsubscribe(channel).catch(() => undefined);
  }

  async incrementWindow(key: string, windowMs: number): Promise<RateLimitCounterResult | null> {
    if (!this.adapter || !this.isConnected()) return null;
    try {
      return await this.adapter.incrementWindow(key, windowMs);
    } catch (error) {
      this.errorCount += 1;
      this.lastErrorCode = error instanceof Error ? error.name : 'RateLimitError';
      return null;
    }
  }

  async acquireLease(key: string, ownerId: string, ttlMs: number): Promise<boolean> {
    if (!this.adapter || !this.isConnected()) return false;
    return this.adapter.acquireLease(key, ownerId, ttlMs);
  }

  async acquireFencedLease(
    leaseKey: string,
    fenceKey: string,
    ownerId: string,
    ttlMs: number,
  ): Promise<{ acquired: boolean; fencingToken: number | null }> {
    if (!this.adapter || !this.isConnected()) {
      return { acquired: false, fencingToken: null };
    }
    try {
      return await this.adapter.acquireFencedLease(leaseKey, fenceKey, ownerId, ttlMs);
    } catch (error) {
      this.errorCount += 1;
      this.lastErrorCode = error instanceof Error ? error.name : 'LeaseAcquireError';
      return { acquired: false, fencingToken: null };
    }
  }

  async renewLease(key: string, ownerId: string, ttlMs: number): Promise<boolean> {
    if (!this.adapter || !this.isConnected()) return false;
    try {
      return await this.adapter.renewLease(key, ownerId, ttlMs);
    } catch {
      return false;
    }
  }

  async releaseLease(key: string, ownerId: string): Promise<boolean> {
    if (!this.adapter || !this.isConnected()) return false;
    try {
      return await this.adapter.releaseLease(key, ownerId);
    } catch {
      return false;
    }
  }

  async inspectLease(
    key: string,
  ): Promise<{ ownerId: string | null; fencingToken: number | null; ttlMs: number }> {
    if (!this.adapter || !this.isConnected()) {
      return { ownerId: null, fencingToken: null, ttlMs: 0 };
    }
    try {
      return await this.adapter.inspectLease(key);
    } catch {
      return { ownerId: null, fencingToken: null, ttlMs: 0 };
    }
  }

  async tryAcquireAiSlot(params: {
    now: number;
    globalConcurrency: number;
    minIntervalMs: number;
    leaseToken: string;
    leaseTtlMs: number;
    model?: string;
  }): Promise<DistributedAiSlotResult> {
    if (!this.adapter || !this.isConnected()) {
      return { status: 'unavailable', waitMs: 0 };
    }
    try {
      return await this.adapter.tryAcquireAiSlot(params);
    } catch {
      return { status: 'unavailable', waitMs: 0 };
    }
  }

  async releaseAiSlot(leaseToken: string): Promise<void> {
    if (!this.adapter) return;
    await this.adapter.releaseAiSlot(leaseToken).catch(() => undefined);
  }

  async getSharedAiCircuit(now: number, model?: string): Promise<SharedAiCircuitRecord | null> {
    if (!this.adapter || !this.isConnected()) return null;
    return this.adapter.getSharedAiCircuit(now, model).catch(() => null);
  }

  async setSharedAiCircuit(
    openUntil: number,
    reason: string,
    now: number,
    model?: string,
  ): Promise<void> {
    if (!this.adapter || !this.isConnected()) return;
    await this.adapter.setSharedAiCircuit(openUntil, reason, now, model).catch(() => undefined);
  }

  async clearSharedAiCircuit(model?: string): Promise<void> {
    if (!this.adapter || !this.isConnected()) return;
    await this.adapter.clearSharedAiCircuit(model).catch(() => undefined);
  }
}

export const redisService = new RedisService();
