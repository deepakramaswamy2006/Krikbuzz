import { Router } from 'express';
import { profileResponseSchema, progressionResponseSchema } from '@krikbuzz/shared';
import { isDatabaseConnected, isTransientDatabaseError, markDatabaseDisconnected } from '../db/connection.js';
import { requireAuth } from '../middleware/auth.middleware.js';
import { getUserProgressionOverview } from '../services/progression.js';

export const usersRouter = Router();

usersRouter.get('/me', requireAuth, (request, response) => {
  if (!request.user) {
    response.status(401).json({ error: 'Authentication required' });
    return;
  }

  response.status(200).json(profileResponseSchema.parse({ user: request.user }));
});

usersRouter.get('/me/progression', requireAuth, async (request, response, next) => {
  if (!request.user) {
    response.status(401).json({ error: 'Authentication required' });
    return;
  }

  try {
    if (!isDatabaseConnected()) {
      response.status(503).json({ error: 'Database unavailable' });
      return;
    }

    const overview = await getUserProgressionOverview(request.user.id);
    response.status(200).json(progressionResponseSchema.parse(overview));
  } catch (error) {
    if (isTransientDatabaseError(error)) {
      markDatabaseDisconnected(error);
      response.status(503).json({ error: 'Database unavailable' });
      return;
    }
    next(error);
  }
});
