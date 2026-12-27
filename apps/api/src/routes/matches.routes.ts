import { Router } from 'express';
import { z } from 'zod';
import {
  adminSimulateStepResponseSchema,
  ballsResponseSchema,
  matchDetailResponseSchema,
  matchListResponseSchema,
} from '@krikbuzz/shared';
import {
  isDatabaseConnected,
  isTransientDatabaseError,
  markDatabaseDisconnected,
} from '../db/connection.js';
import { requireAuth } from '../middleware/auth.middleware.js';
import { requireAdmin } from '../middleware/admin.middleware.js';
import { assertControllableMatchExists } from '../services/adminMatchOps.js';
import { matchSimulator, SimulatorControlError } from '../services/matchSimulator.js';
import {
  DEFAULT_BALLS_PAGE_LIMIT,
  MAX_BALLS_PAGE_LIMIT,
  getMatchBallsSince,
  getMatchScoreboard,
  listMatches,
} from '../services/scoreboard.js';

export const matchesRouter = Router();

const matchIdParamSchema = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9_-]{1,64}$/, 'Invalid match identifier.');

const ballsQuerySchema = z.object({
  since: z
    .string()
    .optional()
    .transform((value) => (value === undefined ? 0 : Number(value)))
    .refine(
      (value) => Number.isInteger(value) && value >= 0,
      'since must be a non-negative integer.',
    ),
  limit: z
    .string()
    .optional()
    .transform((value) => (value === undefined ? DEFAULT_BALLS_PAGE_LIMIT : Number(value)))
    .refine(
      (value) => Number.isInteger(value) && value >= 1 && value <= MAX_BALLS_PAGE_LIMIT,
      `limit must be an integer between 1 and ${MAX_BALLS_PAGE_LIMIT}.`,
    ),
});

matchesRouter.get('/', async (_request, response, next) => {
  try {
    if (!isDatabaseConnected()) {
      response.status(503).json({ error: 'Database unavailable' });
      return;
    }

    const matches = await listMatches();
    response.status(200).json(matchListResponseSchema.parse({ matches }));
  } catch (error) {
    if (isTransientDatabaseError(error)) {
      markDatabaseDisconnected(error);
      response.status(503).json({ error: 'Database unavailable' });
      return;
    }
    next(error);
  }
});

matchesRouter.get('/:id', async (request, response, next) => {
  const idParsed = matchIdParamSchema.safeParse(request.params.id);
  if (!idParsed.success) {
    response.status(400).json({ error: idParsed.error.issues[0]?.message ?? 'Invalid match ID.' });
    return;
  }

  try {
    if (!isDatabaseConnected()) {
      response.status(503).json({ error: 'Database unavailable' });
      return;
    }

    const detail = await getMatchScoreboard(idParsed.data);
    if (!detail) {
      response.status(404).json({ error: 'Match not found' });
      return;
    }

    response.status(200).json(matchDetailResponseSchema.parse(detail));
  } catch (error) {
    if (isTransientDatabaseError(error)) {
      markDatabaseDisconnected(error);
      response.status(503).json({ error: 'Database unavailable' });
      return;
    }
    next(error);
  }
});

matchesRouter.get('/:id/balls', async (request, response, next) => {
  const idParsed = matchIdParamSchema.safeParse(request.params.id);
  if (!idParsed.success) {
    response.status(400).json({ error: idParsed.error.issues[0]?.message ?? 'Invalid match ID.' });
    return;
  }

  const queryParsed = ballsQuerySchema.safeParse({
    since: typeof request.query.since === 'string' ? request.query.since : undefined,
    limit: typeof request.query.limit === 'string' ? request.query.limit : undefined,
  });

  if (!queryParsed.success || typeof request.query.since === 'object' || typeof request.query.limit === 'object') {
    response.status(400).json({
      error: queryParsed.success
        ? 'Invalid query parameter format.'
        : (queryParsed.error.issues[0]?.message ?? 'Invalid query parameters.'),
    });
    return;
  }

  try {
    if (!isDatabaseConnected()) {
      response.status(503).json({ error: 'Database unavailable' });
      return;
    }

    const result = await getMatchBallsSince({
      matchId: idParsed.data,
      since: queryParsed.data.since,
      limit: queryParsed.data.limit,
    });

    if (!result.exists) {
      response.status(404).json({ error: 'Match not found' });
      return;
    }

    response.status(200).json(ballsResponseSchema.parse({ balls: result.balls }));
  } catch (error) {
    if (isTransientDatabaseError(error)) {
      markDatabaseDisconnected(error);
      response.status(503).json({ error: 'Database unavailable' });
      return;
    }
    next(error);
  }
});

matchesRouter.post('/:id/simulate', requireAuth, requireAdmin, async (request, response, next) => {
  const idParsed = matchIdParamSchema.safeParse(request.params.id);
  if (!idParsed.success) {
    response.status(400).json({ error: idParsed.error.issues[0]?.message ?? 'Invalid match ID.' });
    return;
  }

  try {
    await assertControllableMatchExists(idParsed.data);
    const result = await matchSimulator.simulateSingleStep();
    response.status(200).json(
      adminSimulateStepResponseSchema.parse({
        match: result.match,
        ball: result.ball,
        simulatorState: result.simulatorState,
        simulated: true,
      }),
    );
  } catch (error) {
    if (error instanceof SimulatorControlError) {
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
