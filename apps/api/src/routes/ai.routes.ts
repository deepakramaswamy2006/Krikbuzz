import { Router } from 'express';
import { z } from 'zod';
import {
  askMatchRequestSchema,
  askMatchResponseSchema,
  chatListResponseSchema,
  chatMessageRequestSchema,
  chatPostResponseSchema,
  commentaryListResponseSchema,
  matchIdSchema,
} from '@krikbuzz/shared';
import {
  isDatabaseConnected,
  isTransientDatabaseError,
  markDatabaseDisconnected,
} from '../db/connection.js';
import { requireAuth } from '../middleware/auth.middleware.js';
import { MatchModel, type MatchFields } from '../models/Match.js';
import { listRecentCommentary } from '../services/aiCommentary.js';
import { AskMatchHttpError, answerMatchQuestion } from '../services/askMatch.js';
import { consumeRateLimit } from '../services/rateLimiter.js';
import {
  ChatHttpError,
  listMatchChatMessages,
  submitMatchChatMessage,
} from '../services/chat.js';

export const aiRouter = Router();

const limitQuerySchema = z
  .string()
  .optional()
  .transform((v) => (v === undefined ? 20 : Number(v)))
  .refine((v) => Number.isInteger(v) && v >= 1 && v <= 50, 'limit must be between 1 and 50.');

aiRouter.get('/:id/commentary', async (request, response, next) => {
  const idParsed = matchIdSchema.safeParse(request.params.id);
  if (!idParsed.success) {
    response.status(400).json({ error: idParsed.error.issues[0]?.message ?? 'Invalid match ID.' });
    return;
  }

  const limitParsed = limitQuerySchema.safeParse(
    typeof request.query.limit === 'string' ? request.query.limit : undefined,
  );
  if (!limitParsed.success) {
    response.status(400).json({ error: limitParsed.error.issues[0]?.message ?? 'Invalid limit.' });
    return;
  }

  try {
    if (!isDatabaseConnected()) {
      response.status(503).json({ error: 'Database unavailable' });
      return;
    }

    const match = await MatchModel.findOne({ matchId: idParsed.data })
      .select('simulationCycle')
      .lean<Pick<MatchFields, 'simulationCycle'> | null>();
    if (!match) {
      response.status(404).json({ error: 'Match not found' });
      return;
    }

    const commentary = await listRecentCommentary(
      idParsed.data,
      match.simulationCycle,
      limitParsed.data,
    );
    response.status(200).json(commentaryListResponseSchema.parse({ commentary }));
  } catch (error) {
    if (isTransientDatabaseError(error)) {
      markDatabaseDisconnected(error);
      response.status(503).json({ error: 'Database unavailable' });
      return;
    }
    next(error);
  }
});

aiRouter.post('/:id/ask', requireAuth, async (request, response, next) => {
  const idParsed = matchIdSchema.safeParse(request.params.id);
  if (!idParsed.success) {
    response.status(400).json({ error: idParsed.error.issues[0]?.message ?? 'Invalid match ID.' });
    return;
  }

  const bodyParsed = askMatchRequestSchema.safeParse(request.body);
  if (!bodyParsed.success) {
    response.status(400).json({
      error: bodyParsed.error.issues[0]?.message ?? 'Invalid question.',
    });
    return;
  }

  try {
    if (!isDatabaseConnected()) {
      response.status(503).json({ error: 'Database unavailable' });
      return;
    }

    if (request.user) {
      const askLimit = await consumeRateLimit({
        namespace: 'ask',
        key: request.user.id,
        limit: 10,
        windowMs: 60_000,
      });
      if (!askLimit.allowed) {
        response.setHeader('Retry-After', String(Math.max(1, Math.ceil(askLimit.resetMs / 1000))));
        response.status(429).json({
          error: 'Too many Ask the Match questions. Please wait a moment before trying again.',
        });
        return;
      }
    }

    const result = await answerMatchQuestion(idParsed.data, bodyParsed.data.question);
    response.status(200).json(askMatchResponseSchema.parse(result));
  } catch (error) {
    if (error instanceof AskMatchHttpError) {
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

aiRouter.get('/:id/chat', async (request, response, next) => {
  const idParsed = matchIdSchema.safeParse(request.params.id);
  if (!idParsed.success) {
    response.status(400).json({ error: idParsed.error.issues[0]?.message ?? 'Invalid match ID.' });
    return;
  }

  const limitParsed = limitQuerySchema.safeParse(
    typeof request.query.limit === 'string' ? request.query.limit : undefined,
  );
  if (!limitParsed.success) {
    response.status(400).json({ error: limitParsed.error.issues[0]?.message ?? 'Invalid limit.' });
    return;
  }

  try {
    if (!isDatabaseConnected()) {
      response.status(503).json({ error: 'Database unavailable' });
      return;
    }

    const messages = await listMatchChatMessages(idParsed.data, limitParsed.data);
    response.status(200).json(chatListResponseSchema.parse({ messages }));
  } catch (error) {
    if (error instanceof ChatHttpError) {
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

aiRouter.post('/:id/chat', requireAuth, async (request, response, next) => {
  const idParsed = matchIdSchema.safeParse(request.params.id);
  if (!idParsed.success) {
    response.status(400).json({ error: idParsed.error.issues[0]?.message ?? 'Invalid match ID.' });
    return;
  }

  const bodyParsed = chatMessageRequestSchema.safeParse(request.body);
  if (!bodyParsed.success) {
    response.status(400).json({
      error: bodyParsed.error.issues[0]?.message ?? 'Invalid chat message.',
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

    const result = await submitMatchChatMessage({
      matchId: idParsed.data,
      userId: request.user.id,
      userName: request.user.name,
      text: bodyParsed.data.text,
      clientRequestId: bodyParsed.data.clientRequestId,
    });

    response
      .status(result.deduplicated ? 200 : 201)
      .json(chatPostResponseSchema.parse({ message: result.message }));
  } catch (error) {
    if (error instanceof ChatHttpError) {
      response.status(error.status).json({
        error: error.message,
        ...(error.reason ? { reason: error.reason } : {}),
      });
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
