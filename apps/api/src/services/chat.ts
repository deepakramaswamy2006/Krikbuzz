import mongoose from 'mongoose';
import type { ChatMessageView } from '@krikbuzz/shared';
import { getGroqConfig } from '../config.js';
import { ChatMessageModel, serializeChatMessage, type ChatMessageFields } from '../models/ChatMessage.js';
import { MatchModel } from '../models/Match.js';
import { isDuplicateKeyError } from '../models/User.js';
import { matchHub } from '../ws/matchHub.js';
import { completeWithGroq, logFallbackAiUsage } from './groqClient.js';
import { clearLocalRateLimiters, consumeRateLimit } from './rateLimiter.js';

const CHAT_WINDOW_MS = 10_000;
const CHAT_MAX_PER_WINDOW = 5;

export class ChatHttpError extends Error {
  readonly status: number;
  readonly reason?: string;

  constructor(status: number, message: string, reason?: string) {
    super(message);
    this.name = 'ChatHttpError';
    this.status = status;
    this.reason = reason;
  }
}

export function clearChatRateLimits(): void {
  clearLocalRateLimiters();
}

async function checkAndRecordChatRateLimit(userId: string): Promise<void> {
  const result = await consumeRateLimit({
    namespace: 'chat',
    key: userId,
    limit: CHAT_MAX_PER_WINDOW,
    windowMs: CHAT_WINDOW_MS,
  });

  if (!result.allowed) {
    throw new ChatHttpError(
      429,
      'Rate limit exceeded: maximum 5 messages every 10 seconds.',
      'rate_limit',
    );
  }
}

const BLOCKED_MODERATION_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  {
    pattern:
      /\b(kill\s+yourself|kys|i\s+will\s+kill|murder\s+you|shoot\s+you|go\s+die|drop\s+dead|bomb\s+threat)\b/i,
    reason: 'Threatening or violent content is not allowed.',
  },
  {
    pattern: /\b(nigger|faggot|kike|chink|spic|retard)\b/i,
    reason: 'Hateful slurs and abusive language are not allowed.',
  },
  {
    pattern: /\b(fuck\s+you|bitch|asshole|cunt|whore|motherfucker)\b/i,
    reason: 'Abusive or harassing language is not allowed.',
  },
  {
    pattern: /\b(doxx|swat\s+them|send\s+their\s+address)\b/i,
    reason: 'Harassment and doxxing are not allowed.',
  },
];

export async function moderateChatMessage(
  matchId: string,
  text: string,
): Promise<{ allowed: boolean; reason?: string; provider: 'groq' | 'fallback' }> {
  const startedAt = Date.now();

  for (const rule of BLOCKED_MODERATION_PATTERNS) {
    if (rule.pattern.test(text)) {
      await logFallbackAiUsage({
        feature: 'moderation',
        matchId,
        status: 'blocked',
        latencyMs: Date.now() - startedAt,
      });
      return { allowed: false, reason: rule.reason, provider: 'fallback' };
    }
  }

  const cfg = getGroqConfig();
  if (!cfg.apiKey) {
    await logFallbackAiUsage({
      feature: 'moderation',
      matchId,
      status: 'success',
      latencyMs: Date.now() - startedAt,
    });
    return { allowed: true, provider: 'fallback' };
  }

  // When Groq is configured, require moderation verdict; never silently publish on timeout/error.
  try {
    const verdict = await completeWithGroq(
      [
        {
          role: 'system',
          content:
            'You are a strict chat safety moderator for a sports fan arena. Classify the user chat message as SAFE or BLOCKED (block hate speech, slurs, threats, harassment, explicit abuse, or harmful content; allow normal sports banter and cheering). Reply with exactly "SAFE" or "BLOCKED: <brief reason>".',
        },
        {
          role: 'user',
          content: `<chat_message>${text}</chat_message>`,
        },
      ],
      {
        feature: 'moderation',
        matchId,
        maxTokens: 1024,
        timeoutMs: cfg.moderationTimeoutMs,
        temperature: 0,
        maxRetries: 1,
        dedupeKey: `moderation:${matchId}:${text.trim().toLowerCase().slice(0, 120)}`,
      },
    );

    const normalized = verdict.trim();
    if (/^BLOCKED\b/i.test(normalized)) {
      const reason =
        normalized.replace(/^BLOCKED[:\s-]*/i, '').trim() ||
        'Message violates community safety guidelines.';
      return { allowed: false, reason, provider: 'groq' };
    }
    if (/^SAFE\b/i.test(normalized)) {
      return { allowed: true, provider: 'groq' };
    }

    throw new ChatHttpError(
      503,
      'Chat moderation service returned an inconclusive response. Please try again.',
    );
  } catch (error) {
    if (error instanceof ChatHttpError) throw error;
    throw new ChatHttpError(
      503,
      'Chat moderation service is temporarily unavailable. Message was not sent.',
    );
  }
}

export async function listMatchChatMessages(
  matchId: string,
  limit = 50,
): Promise<ChatMessageView[]> {
  const exists = await MatchModel.exists({ matchId });
  if (!exists) {
    throw new ChatHttpError(404, 'Match not found');
  }

  const docs = await ChatMessageModel.find({ matchId })
    .sort({ createdAt: -1 })
    .limit(limit)
    .lean<(ChatMessageFields & { _id: unknown })[]>();

  return docs.reverse().map(serializeChatMessage);
}

export async function submitMatchChatMessage(params: {
  matchId: string;
  userId: string;
  userName: string;
  text: string;
  clientRequestId?: string;
}): Promise<{ message: ChatMessageView; deduplicated: boolean }> {
  const exists = await MatchModel.exists({ matchId: params.matchId });
  if (!exists) {
    throw new ChatHttpError(404, 'Match not found');
  }

  const userObjectId = new mongoose.Types.ObjectId(params.userId);
  if (params.clientRequestId) {
    const existing = await ChatMessageModel.findOne({
      matchId: params.matchId,
      userId: userObjectId,
      clientRequestId: params.clientRequestId,
    }).lean<(ChatMessageFields & { _id: unknown }) | null>();

    if (existing) {
      return { message: serializeChatMessage(existing), deduplicated: true };
    }
  }

  await checkAndRecordChatRateLimit(params.userId);

  const moderation = await moderateChatMessage(params.matchId, params.text);
  if (!moderation.allowed) {
    const reason = moderation.reason ?? 'Message blocked by moderation policy.';
    matchHub.publishUserEvent(params.userId, {
      type: 'chat:blocked',
      matchId: params.matchId,
      reason,
    });
    throw new ChatHttpError(422, reason, reason);
  }

  try {
    const created = await ChatMessageModel.create({
      matchId: params.matchId,
      userId: userObjectId,
      userName: params.userName,
      text: params.text,
      moderationStatus: 'accepted',
      moderationProvider: moderation.provider,
      ...(params.clientRequestId ? { clientRequestId: params.clientRequestId } : {}),
    });

    const view = serializeChatMessage(created.toObject() as ChatMessageFields & { _id: unknown });
    matchHub.publishMatchEvent(params.matchId, {
      type: 'chat:message',
      matchId: params.matchId,
      message: view,
    });
    return { message: view, deduplicated: false };
  } catch (error) {
    if (isDuplicateKeyError(error) && params.clientRequestId) {
      const existing = await ChatMessageModel.findOne({
        matchId: params.matchId,
        userId: userObjectId,
        clientRequestId: params.clientRequestId,
      }).lean<(ChatMessageFields & { _id: unknown }) | null>();
      if (existing) {
        return { message: serializeChatMessage(existing), deduplicated: true };
      }
    }
    throw error;
  }
}
