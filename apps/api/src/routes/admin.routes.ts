import { Router } from 'express';
import {
  adminMatchStatusSchema,
  adminSimulationControlResponseSchema,
  matchIdSchema,
} from '@krikbuzz/shared';
import {
  isDatabaseConnected,
  isTransientDatabaseError,
  markDatabaseDisconnected,
} from '../db/connection.js';
import { requireAuth } from '../middleware/auth.middleware.js';
import { requireAdmin } from '../middleware/admin.middleware.js';
import {
  assertControllableMatchExists,
  buildAdminMatchStatus,
} from '../services/adminMatchOps.js';
import { getGroqMetricsSnapshot } from '../services/groqClient.js';
import { matchSimulator, SimulatorControlError } from '../services/matchSimulator.js';
import { getRateLimiterTelemetry } from '../services/rateLimiter.js';
import { redisService } from '../services/redis.js';

export const adminRouter = Router();

adminRouter.get('/status', requireAuth, requireAdmin, (request, response) => {
  response.status(200).json({
    status: 'ok',
    role: request.user?.role,
  });
});

adminRouter.get('/ai-metrics', requireAuth, requireAdmin, (_request, response) => {
  response.status(200).json({
    metrics: getGroqMetricsSnapshot(),
    redis: redisService.getStatusSnapshot(),
    rateLimits: getRateLimiterTelemetry(),
  });
});

adminRouter.get('/matches/:id/status', requireAuth, requireAdmin, async (request, response, next) => {
  const idParsed = matchIdSchema.safeParse(request.params.id);
  if (!idParsed.success) {
    response.status(400).json({ error: idParsed.error.issues[0]?.message ?? 'Invalid match ID.' });
    return;
  }

  try {
    if (!isDatabaseConnected()) {
      response.status(503).json({ error: 'Database unavailable' });
      return;
    }

    const status = await buildAdminMatchStatus(idParsed.data);
    if (!status) {
      response.status(404).json({ error: 'Match not found' });
      return;
    }

    response.status(200).json(adminMatchStatusSchema.parse(status));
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

adminRouter.post(
  '/matches/:id/start',
  requireAuth,
  requireAdmin,
  async (request, response, next) => {
    const idParsed = matchIdSchema.safeParse(request.params.id);
    if (!idParsed.success) {
      response.status(400).json({ error: idParsed.error.issues[0]?.message ?? 'Invalid match ID.' });
      return;
    }

    try {
      await assertControllableMatchExists(idParsed.data);
      const res = await matchSimulator.adminStart();
      const status = await buildAdminMatchStatus(idParsed.data);
      if (!status) {
        response.status(404).json({ error: 'Match not found' });
        return;
      }
      response.status(200).json(
        adminSimulationControlResponseSchema.parse({
          action: 'start',
          changed: res.changed,
          status,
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
  },
);

adminRouter.post(
  '/matches/:id/pause',
  requireAuth,
  requireAdmin,
  async (request, response, next) => {
    const idParsed = matchIdSchema.safeParse(request.params.id);
    if (!idParsed.success) {
      response.status(400).json({ error: idParsed.error.issues[0]?.message ?? 'Invalid match ID.' });
      return;
    }

    try {
      await assertControllableMatchExists(idParsed.data);
      const res = await matchSimulator.adminPause();
      const status = await buildAdminMatchStatus(idParsed.data);
      if (!status) {
        response.status(404).json({ error: 'Match not found' });
        return;
      }
      response.status(200).json(
        adminSimulationControlResponseSchema.parse({
          action: 'pause',
          changed: res.changed,
          status,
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
  },
);

adminRouter.post(
  '/matches/:id/resume',
  requireAuth,
  requireAdmin,
  async (request, response, next) => {
    const idParsed = matchIdSchema.safeParse(request.params.id);
    if (!idParsed.success) {
      response.status(400).json({ error: idParsed.error.issues[0]?.message ?? 'Invalid match ID.' });
      return;
    }

    try {
      await assertControllableMatchExists(idParsed.data);
      const res = await matchSimulator.adminResume();
      const status = await buildAdminMatchStatus(idParsed.data);
      if (!status) {
        response.status(404).json({ error: 'Match not found' });
        return;
      }
      response.status(200).json(
        adminSimulationControlResponseSchema.parse({
          action: 'resume',
          changed: res.changed,
          status,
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
  },
);
