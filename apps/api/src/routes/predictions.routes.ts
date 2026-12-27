import { Router, type Request } from 'express';
import { z } from 'zod';
import {
  createPredictionRequestSchema,
  createPredictionResponseSchema,
  crowdPulseResponseSchema,
  leaderboardResponseSchema,
  matchIdSchema,
  myPredictionsResponseSchema,
} from '@krikbuzz/shared';
import { isDatabaseConnected, isTransientDatabaseError, markDatabaseDisconnected } from '../db/connection.js';
import { requireAuth } from '../middleware/auth.middleware.js';
import { verifyAuthToken } from '../utils/jwt.js';
import { matchHub } from '../ws/matchHub.js';
import {
  PredictionHttpError,
  getMatchCrowdPulse,
  getMatchLeaderboard,
  getUserMatchPredictions,
  submitUserPrediction,
} from '../services/predictions.js';

export const predictionsRouter = Router();

const crowdQuerySchema = z.object({
  innings: z
    .string()
    .optional()
    .transform((v) => (v === undefined ? undefined : Number(v)))
    .refine((v) => v === undefined || v === 1 || v === 2, 'innings must be 1 or 2.'),
  over: z
    .string()
    .optional()
    .transform((v) => (v === undefined ? undefined : Number(v)))
    .refine((v) => v === undefined || (Number.isInteger(v) && v >= 0), 'over must be a non-negative integer.'),
});

const leaderboardQuerySchema = z.object({
  page: z
    .string()
    .optional()
    .transform((v) => (v === undefined ? 1 : Number(v)))
    .refine((v) => Number.isInteger(v) && v >= 1, 'page must be an integer >= 1.'),
  limit: z
    .string()
    .optional()
    .transform((v) => (v === undefined ? 20 : Number(v)))
    .refine((v) => Number.isInteger(v) && v >= 1 && v <= 50, 'limit must be between 1 and 50.'),
});

function extractOptionalUserId(request: Request): string | undefined {
  const authHeader = request.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return undefined;
  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) return undefined;
  try {
    return verifyAuthToken(token).sub;
  } catch {
    return undefined;
  }
}

predictionsRouter.post('/:id/predictions', requireAuth, async (request, response, next) => {
  const idParsed = matchIdSchema.safeParse(request.params.id);
  if (!idParsed.success) {
    response.status(400).json({ error: idParsed.error.issues[0]?.message ?? 'Invalid match ID.' });
    return;
  }

  const bodyParsed = createPredictionRequestSchema.safeParse(request.body);
  if (!bodyParsed.success) {
    response.status(400).json({
      error: bodyParsed.error.issues[0]?.message ?? 'Invalid prediction payload.',
    });
    return;
  }

  if (!request.user) {
    response.status(401).json({ error: 'Authentication required' });
    return;
  }

  try {
    if (!isDatabaseConnected()) {
      response.status(503).json({ error: 'Database unavailable' });
      return;
    }

    const result = await submitUserPrediction({
      matchId: idParsed.data,
      userId: request.user.id,
      innings: bodyParsed.data.innings,
      over: bodyParsed.data.over,
      bucket: bodyParsed.data.bucket,
    });

    matchHub.publishMatchEvent(idParsed.data, {
      type: 'crowd:updated',
      crowd: result.crowd,
    });

    response.status(201).json(createPredictionResponseSchema.parse({ prediction: result.prediction }));
  } catch (error) {
    if (error instanceof PredictionHttpError) {
      response.status(error.status).json({ error: error.message });
      return;
    }
    if (isTransientDatabaseError(error)) {
      markDatabaseDisconnected(error);
      response.status(503).json({ error: 'Database unavailable' });
      return;
    }
    next(error);
  }
});

predictionsRouter.get('/:id/predictions/me', requireAuth, async (request, response, next) => {
  const idParsed = matchIdSchema.safeParse(request.params.id);
  if (!idParsed.success) {
    response.status(400).json({ error: idParsed.error.issues[0]?.message ?? 'Invalid match ID.' });
    return;
  }

  if (!request.user) {
    response.status(401).json({ error: 'Authentication required' });
    return;
  }

  let cycle: number | undefined;
  if (request.query.cycle !== undefined) {
    const parsedCycle = Number(request.query.cycle);
    if (!Number.isInteger(parsedCycle) || parsedCycle < 1) {
      response.status(400).json({ error: 'cycle must be a positive integer.' });
      return;
    }
    cycle = parsedCycle;
  }

  try {
    if (!isDatabaseConnected()) {
      response.status(503).json({ error: 'Database unavailable' });
      return;
    }

    const predictions = await getUserMatchPredictions({
      matchId: idParsed.data,
      userId: request.user.id,
      cycle,
    });

    response.status(200).json(myPredictionsResponseSchema.parse({ predictions }));
  } catch (error) {
    if (error instanceof PredictionHttpError) {
      response.status(error.status).json({ error: error.message });
      return;
    }
    if (isTransientDatabaseError(error)) {
      markDatabaseDisconnected(error);
      response.status(503).json({ error: 'Database unavailable' });
      return;
    }
    next(error);
  }
});

predictionsRouter.get('/:id/predictions/crowd', async (request, response, next) => {
  const idParsed = matchIdSchema.safeParse(request.params.id);
  if (!idParsed.success) {
    response.status(400).json({ error: idParsed.error.issues[0]?.message ?? 'Invalid match ID.' });
    return;
  }

  const queryParsed = crowdQuerySchema.safeParse({
    innings: typeof request.query.innings === 'string' ? request.query.innings : undefined,
    over: typeof request.query.over === 'string' ? request.query.over : undefined,
  });

  if (!queryParsed.success) {
    response.status(400).json({
      error: queryParsed.error.issues[0]?.message ?? 'Invalid crowd query parameters.',
    });
    return;
  }

  try {
    if (!isDatabaseConnected()) {
      response.status(503).json({ error: 'Database unavailable' });
      return;
    }

    const crowd = await getMatchCrowdPulse({
      matchId: idParsed.data,
      innings: queryParsed.data.innings as 1 | 2 | undefined,
      over: queryParsed.data.over,
    });

    response.status(200).json(crowdPulseResponseSchema.parse(crowd));
  } catch (error) {
    if (error instanceof PredictionHttpError) {
      response.status(error.status).json({ error: error.message });
      return;
    }
    if (isTransientDatabaseError(error)) {
      markDatabaseDisconnected(error);
      response.status(503).json({ error: 'Database unavailable' });
      return;
    }
    next(error);
  }
});

predictionsRouter.get('/:id/leaderboard', async (request, response, next) => {
  const idParsed = matchIdSchema.safeParse(request.params.id);
  if (!idParsed.success) {
    response.status(400).json({ error: idParsed.error.issues[0]?.message ?? 'Invalid match ID.' });
    return;
  }

  const queryParsed = leaderboardQuerySchema.safeParse({
    page: typeof request.query.page === 'string' ? request.query.page : undefined,
    limit: typeof request.query.limit === 'string' ? request.query.limit : undefined,
  });

  if (!queryParsed.success) {
    response.status(400).json({
      error: queryParsed.error.issues[0]?.message ?? 'Invalid pagination parameters.',
    });
    return;
  }

  try {
    if (!isDatabaseConnected()) {
      response.status(503).json({ error: 'Database unavailable' });
      return;
    }

    const leaderboard = await getMatchLeaderboard({
      matchId: idParsed.data,
      page: queryParsed.data.page,
      limit: queryParsed.data.limit,
      currentUserId: extractOptionalUserId(request),
    });

    response.status(200).json(leaderboardResponseSchema.parse(leaderboard));
  } catch (error) {
    if (error instanceof PredictionHttpError) {
      response.status(error.status).json({ error: error.message });
      return;
    }
    if (isTransientDatabaseError(error)) {
      markDatabaseDisconnected(error);
      response.status(503).json({ error: 'Database unavailable' });
      return;
    }
    next(error);
  }
});
