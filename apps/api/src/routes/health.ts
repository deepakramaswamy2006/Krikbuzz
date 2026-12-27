import { Router } from 'express';
import { healthResponseSchema, readyResponseSchema } from '@krikbuzz/shared';
import { checkDatabase } from '../db/connection.js';
import { redisService } from '../services/redis.js';

export const healthRouter = Router();

healthRouter.get('/health', (_request, response) => {
  response.json(healthResponseSchema.parse({ status: 'ok' }));
});

healthRouter.get('/ready', async (_request, response) => {
  try {
    const [dbConnected, redisPing] = await Promise.all([
      checkDatabase(),
      redisService.ping(),
    ]);
    const redisSnap = redisService.getStatusSnapshot();
    const payload = readyResponseSchema.parse({
      database: dbConnected ? 'connected' : 'unavailable',
      redis: redisPing.state,
      redisLatencyMs: redisPing.latencyMs,
      pubsub: redisSnap.pubsub,
    });
    response.status(dbConnected ? 200 : 503).json(payload);
  } catch {
    const redisSnap = redisService.getStatusSnapshot();
    response.status(503).json(
      readyResponseSchema.parse({
        database: 'unavailable',
        redis: redisSnap.state,
        redisLatencyMs: redisSnap.lastLatencyMs,
        pubsub: redisSnap.pubsub,
      }),
    );
  }
});
