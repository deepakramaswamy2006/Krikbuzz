import type { RequestHandler } from 'express';
import { config } from '../config.js';
import { consumeRateLimit } from '../services/rateLimiter.js';
import { redisService, type RedisService } from '../services/redis.js';

export interface AuthRateLimiterOptions {
  windowMs?: number;
  limit?: number;
  redis?: RedisService;
}

/**
 * Distributed Redis-backed rate limiter for authentication endpoints,
 * falling back cleanly to per-process in-memory counters if Redis is unavailable
 * (never silently allowing unlimited traffic).
 */
export function createAuthRateLimiter(options?: AuthRateLimiterOptions): RequestHandler {
  const windowMs = options?.windowMs ?? 15 * 60 * 1000;
  const limit = options?.limit ?? 20;
  const redis = options?.redis ?? redisService;

  return async (request, response, next) => {
    if (config.NODE_ENV === 'test' && process.env.ENABLE_TEST_RATE_LIMIT !== 'true') {
      next();
      return;
    }

    const clientIp = request.ip || request.socket.remoteAddress || 'unknown';
    const result = await consumeRateLimit({
      namespace: 'auth',
      key: clientIp,
      limit,
      windowMs,
      redis,
    });

    response.setHeader('RateLimit-Limit', String(limit));
    response.setHeader('RateLimit-Remaining', String(result.remaining));
    response.setHeader('RateLimit-Reset', String(Math.ceil(result.resetMs / 1000)));

    if (!result.allowed) {
      response.setHeader('Retry-After', String(Math.max(1, Math.ceil(result.resetMs / 1000))));
      response.status(429).json({
        error: 'Too many authentication attempts. Please try again later.',
      });
      return;
    }

    next();
  };
}

export const authRateLimiter = createAuthRateLimiter();
