import { redisService, type RedisService } from './redis.js';

export interface RateLimitConsumeInput {
  namespace: 'auth' | 'chat' | 'ask';
  key: string;
  limit: number;
  windowMs: number;
  redis?: RedisService;
}

export interface RateLimitConsumeResult {
  allowed: boolean;
  count: number;
  remaining: number;
  resetMs: number;
  backend: 'redis' | 'memory_fallback';
}

interface LocalCounterBucket {
  count: number;
  expiresAt: number;
}

const localFallbackStore = new Map<string, LocalCounterBucket>();

const telemetry = {
  redisChecks: 0,
  memoryFallbackChecks: 0,
  rejectedRequests: 0,
};

export function clearLocalRateLimiters(): void {
  localFallbackStore.clear();
  telemetry.redisChecks = 0;
  telemetry.memoryFallbackChecks = 0;
  telemetry.rejectedRequests = 0;
}

export function getRateLimiterTelemetry(): {
  mode: 'redis_shared' | 'memory_fallback';
  redisChecks: number;
  memoryFallbackChecks: number;
  rejectedRequests: number;
  fallbackPolicy: {
    auth: string;
    chat: string;
    ask: string;
  };
} {
  return {
    mode: redisService.isConnected() ? 'redis_shared' : 'memory_fallback',
    ...telemetry,
    fallbackPolicy: {
      auth: 'memory_fallback_per_process',
      chat: 'memory_fallback_per_process',
      ask: 'memory_fallback_per_process',
    },
  };
}

function consumeLocalWindow(
  storageKey: string,
  limit: number,
  windowMs: number,
  now = Date.now(),
): RateLimitConsumeResult {
  telemetry.memoryFallbackChecks += 1;
  const existing = localFallbackStore.get(storageKey);

  if (!existing || existing.expiresAt <= now) {
    localFallbackStore.set(storageKey, { count: 1, expiresAt: now + windowMs });
    return {
      allowed: true,
      count: 1,
      remaining: Math.max(0, limit - 1),
      resetMs: windowMs,
      backend: 'memory_fallback',
    };
  }

  existing.count += 1;
  const allowed = existing.count <= limit;
  if (!allowed) {
    telemetry.rejectedRequests += 1;
  }

  return {
    allowed,
    count: existing.count,
    remaining: Math.max(0, limit - existing.count),
    resetMs: Math.max(0, existing.expiresAt - now),
    backend: 'memory_fallback',
  };
}

/**
 * Atomic shared Redis rate limiter with automatic bounded in-memory fallback.
 * When Redis is disabled or temporarily unavailable, requests fall back to per-process
 * counters instead of allowing unlimited traffic.
 */
export async function consumeRateLimit(
  input: RateLimitConsumeInput,
): Promise<RateLimitConsumeResult> {
  const client = input.redis ?? redisService;
  const namespacedKey = `krikbuzz:rl:${input.namespace}:${input.key}`;

  if (client.isConnected()) {
    const redisCounter = await client.incrementWindow(namespacedKey, input.windowMs);
    if (redisCounter) {
      telemetry.redisChecks += 1;
      const allowed = redisCounter.count <= input.limit;
      if (!allowed) {
        telemetry.rejectedRequests += 1;
      }
      return {
        allowed,
        count: redisCounter.count,
        remaining: Math.max(0, input.limit - redisCounter.count),
        resetMs: redisCounter.ttlMs > 0 ? redisCounter.ttlMs : input.windowMs,
        backend: 'redis',
      };
    }
  }

  return consumeLocalWindow(namespacedKey, input.limit, input.windowMs);
}
