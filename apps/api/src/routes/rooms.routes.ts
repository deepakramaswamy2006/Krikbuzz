import { Router } from 'express';
import {
  createRoomRequestSchema,
  joinRoomRequestSchema,
  roomDetailResponseSchema,
  roomLeaderboardResponseSchema,
  roomListResponseSchema,
} from '@krikbuzz/shared';
import {
  isDatabaseConnected,
  isTransientDatabaseError,
  markDatabaseDisconnected,
} from '../db/connection.js';
import { requireAuth } from '../middleware/auth.middleware.js';
import {
  RoomHttpError,
  createRivalryRoom,
  getRivalryRoomDetail,
  getRivalryRoomLeaderboard,
  joinRivalryRoomByCode,
  leaveRivalryRoom,
  listUserRivalryRooms,
} from '../services/rooms.js';

export const roomsRouter = Router();

roomsRouter.use(requireAuth);

roomsRouter.get('/', async (request, response, next) => {
  if (!request.user) {
    response.status(401).json({ error: 'Authentication required' });
    return;
  }

  try {
    if (!isDatabaseConnected()) {
      response.status(503).json({ error: 'Database unavailable' });
      return;
    }

    const rooms = await listUserRivalryRooms(request.user.id);
    response.status(200).json(roomListResponseSchema.parse({ rooms }));
  } catch (error) {
    if (error instanceof RoomHttpError) {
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

roomsRouter.post('/', async (request, response, next) => {
  if (!request.user) {
    response.status(401).json({ error: 'Authentication required' });
    return;
  }

  const parsed = createRoomRequestSchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({
      error: parsed.error.issues[0]?.message ?? 'Invalid room payload.',
    });
    return;
  }

  try {
    if (!isDatabaseConnected()) {
      response.status(503).json({ error: 'Database unavailable' });
      return;
    }

    const detail = await createRivalryRoom({
      ownerId: request.user.id,
      name: parsed.data.name,
      matchId: parsed.data.matchId,
    });
    response.status(201).json(roomDetailResponseSchema.parse(detail));
  } catch (error) {
    if (error instanceof RoomHttpError) {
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

roomsRouter.post('/join', async (request, response, next) => {
  if (!request.user) {
    response.status(401).json({ error: 'Authentication required' });
    return;
  }

  const parsed = joinRoomRequestSchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({
      error: parsed.error.issues[0]?.message ?? 'Invalid invite code.',
    });
    return;
  }

  try {
    if (!isDatabaseConnected()) {
      response.status(503).json({ error: 'Database unavailable' });
      return;
    }

    const detail = await joinRivalryRoomByCode({
      userId: request.user.id,
      inviteCode: parsed.data.inviteCode,
    });
    response.status(200).json(roomDetailResponseSchema.parse(detail));
  } catch (error) {
    if (error instanceof RoomHttpError) {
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

roomsRouter.get('/:id', async (request, response, next) => {
  if (!request.user) {
    response.status(401).json({ error: 'Authentication required' });
    return;
  }

  try {
    if (!isDatabaseConnected()) {
      response.status(503).json({ error: 'Database unavailable' });
      return;
    }

    const detail = await getRivalryRoomDetail(String(request.params.id), request.user.id);
    response.status(200).json(roomDetailResponseSchema.parse(detail));
  } catch (error) {
    if (error instanceof RoomHttpError) {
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

roomsRouter.post('/:id/leave', async (request, response, next) => {
  if (!request.user) {
    response.status(401).json({ error: 'Authentication required' });
    return;
  }

  try {
    if (!isDatabaseConnected()) {
      response.status(503).json({ error: 'Database unavailable' });
      return;
    }

    const result = await leaveRivalryRoom(String(request.params.id), request.user.id);
    response.status(200).json(result);
  } catch (error) {
    if (error instanceof RoomHttpError) {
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

roomsRouter.get('/:id/leaderboard', async (request, response, next) => {
  if (!request.user) {
    response.status(401).json({ error: 'Authentication required' });
    return;
  }

  try {
    if (!isDatabaseConnected()) {
      response.status(503).json({ error: 'Database unavailable' });
      return;
    }

    const leaderboard = await getRivalryRoomLeaderboard(
      String(request.params.id),
      request.user.id,
    );
    response.status(200).json(roomLeaderboardResponseSchema.parse(leaderboard));
  } catch (error) {
    if (error instanceof RoomHttpError) {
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
