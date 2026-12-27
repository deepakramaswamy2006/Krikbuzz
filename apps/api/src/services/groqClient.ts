import { getGroqConfig } from '../config.js';
import { isDatabaseConnected } from '../db/connection.js';
import { logger } from '../logger.js';
import { AiLogModel, type AiFeature } from '../models/AiLog.js';
import {
  extractGroqRateLimitInfo,
  GroqManagerRejectionError,
  groqRequestManager,
  type GroqMetricsSnapshot,
  type GroqRateLimitInfo,
} from './groqRequestManager.js';

export interface GroqMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface GroqCompletionOptions {
  feature: AiFeature;
  matchId: string;
  seq?: number;
  maxTokens?: number;
  temperature?: number;
  maxRetries?: number;
  timeoutMs?: number;
  dedupeKey?: string;
}

export type GroqErrorCategory =
  | 'unconfigured'
  | 'auth'
  | 'permission'
  | 'model_not_found'
  | 'bad_request'
  | 'rate_limited'
  | 'circuit_open'
  | 'queue_full'
  | 'server_error'
  | 'network'
  | 'timeout'
  | 'error';

export class GroqUnavailableError extends Error {
  readonly code: GroqErrorCategory;
  readonly httpStatus?: number;
  readonly providerCode?: string;
  readonly retryable: boolean;
  readonly retryAfterMs?: number;
  readonly rateLimit?: GroqRateLimitInfo;

  constructor(
    code: GroqErrorCategory,
    message: string,
    options?: {
      httpStatus?: number;
      providerCode?: string;
      retryable?: boolean;
      retryAfterMs?: number;
      rateLimit?: GroqRateLimitInfo;
    },
  ) {
    super(message);
    this.name = 'GroqUnavailableError';
    this.code = code;
    this.httpStatus = options?.httpStatus;
    this.providerCode = options?.providerCode;
    this.retryable = options?.retryable ?? false;
    this.retryAfterMs = options?.retryAfterMs;
    this.rateLimit = options?.rateLimit;
  }
}

export interface GroqTransportResult {
  text: string;
  rateLimit?: GroqRateLimitInfo;
}

export type GroqTransport = (params: {
  apiKey: string;
  model: string;
  messages: GroqMessage[];
  maxTokens: number;
  temperature: number;
  timeoutMs: number;
}) => Promise<string | GroqTransportResult>;

const GROQ_ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';
const MAX_INLINE_RETRY_WAIT_MS = 2500;

function sanitizeGroqText(text: string): string {
  return text.replace(/gsk_[A-Za-z0-9_-]+/g, '[REDACTED]').slice(0, 240);
}

function classifyHttpFailure(
  status: number,
  providerCode?: string,
  safeDetail?: string,
  rateLimit?: GroqRateLimitInfo,
): GroqUnavailableError {
  if (status === 401) {
    return new GroqUnavailableError(
      'auth',
      safeDetail || 'Groq authentication failed (HTTP 401). Check GROQ_API_KEY.',
      { httpStatus: status, providerCode, retryable: false, rateLimit },
    );
  }
  if (status === 403) {
    return new GroqUnavailableError(
      'permission',
      safeDetail || 'Groq access forbidden (HTTP 403) for this key or model.',
      { httpStatus: status, providerCode, retryable: false, rateLimit },
    );
  }
  if (status === 404 || providerCode === 'model_not_found') {
    return new GroqUnavailableError(
      'model_not_found',
      safeDetail || `Groq model not found or inaccessible (HTTP ${status}). Check GROQ_MODEL.`,
      {
        httpStatus: status,
        providerCode: providerCode ?? 'model_not_found',
        retryable: false,
        rateLimit,
      },
    );
  }
  if (status === 400 || status === 422) {
    return new GroqUnavailableError(
      'bad_request',
      safeDetail || `Groq rejected request payload (HTTP ${status}).`,
      { httpStatus: status, providerCode, retryable: false, rateLimit },
    );
  }
  if (status === 429) {
    const inferredWait =
      rateLimit?.retryAfterMs ??
      (rateLimit?.limitType === 'tpm' ? rateLimit.resetTokensMs : undefined);
    const retryable =
      rateLimit?.limitType !== 'rpd' &&
      (inferredWait === undefined || inferredWait <= MAX_INLINE_RETRY_WAIT_MS);
    return new GroqUnavailableError(
      'rate_limited',
      safeDetail || 'Groq rate limit reached (HTTP 429).',
      {
        httpStatus: status,
        providerCode: providerCode ?? 'rate_limit_exceeded',
        retryable,
        retryAfterMs: inferredWait,
        rateLimit,
      },
    );
  }
  if (status >= 500) {
    return new GroqUnavailableError(
      'server_error',
      `Groq upstream server error (HTTP ${status}).`,
      { httpStatus: status, providerCode, retryable: true, rateLimit },
    );
  }
  return new GroqUnavailableError(
    'error',
    safeDetail || `Groq returned HTTP ${status}.`,
    { httpStatus: status, providerCode, retryable: false, rateLimit },
  );
}

const defaultTransport: GroqTransport = async ({
  apiKey,
  model,
  messages,
  maxTokens,
  temperature,
  timeoutMs,
}) => {
  let response: Response;
  try {
    response = await fetch(GROQ_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages,
        max_tokens: maxTokens,
        temperature,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    if (
      error instanceof Error &&
      (error.name === 'TimeoutError' ||
        error.name === 'AbortError' ||
        error.message.toLowerCase().includes('timeout'))
    ) {
      throw new GroqUnavailableError('timeout', 'Groq request timed out.', {
        retryable: false,
      });
    }
    const causeCode =
      error instanceof Error &&
      typeof (error as Error & { cause?: { code?: unknown } }).cause?.code === 'string'
        ? (error as Error & { cause?: { code?: string } }).cause?.code
        : undefined;
    throw new GroqUnavailableError(
      'network',
      `Groq network error${causeCode ? ` (${causeCode})` : ''}.`,
      { providerCode: causeCode, retryable: true },
    );
  }

  if (!response.ok) {
    let providerCode: string | undefined;
    let safeMessage: string | undefined;
    try {
      const errBody = (await response.json()) as {
        error?: { code?: string; type?: string; message?: string };
      };
      if (typeof errBody?.error?.code === 'string') {
        providerCode = errBody.error.code;
      } else if (typeof errBody?.error?.type === 'string') {
        providerCode = errBody.error.type;
      }
      if (typeof errBody?.error?.message === 'string') {
        safeMessage = sanitizeGroqText(errBody.error.message);
      }
    } catch {
      // Ignore non-JSON error responses.
    }
    const rateLimit = extractGroqRateLimitInfo(response.headers, safeMessage);
    throw classifyHttpFailure(response.status, providerCode, safeMessage, rateLimit);
  }

  const rateLimit = extractGroqRateLimitInfo(response.headers);
  const data = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const text = data?.choices?.[0]?.message?.content?.trim();
  if (!text) {
    throw new GroqUnavailableError('error', 'Groq returned an empty completion.', {
      retryable: false,
      rateLimit,
    });
  }
  return { text, rateLimit };
};

let activeTransport: GroqTransport = defaultTransport;

export function setGroqTransport(transport: GroqTransport | null): void {
  activeTransport = transport ?? defaultTransport;
}

export function getGroqMetricsSnapshot(): GroqMetricsSnapshot {
  return groqRequestManager.getMetricsSnapshot();
}

async function recordAiLog(params: {
  feature: AiFeature;
  matchId: string;
  provider: 'groq' | 'fallback';
  status: 'success' | 'timeout' | 'error' | 'blocked';
  latencyMs: number;
  seq?: number;
}): Promise<void> {
  if (!isDatabaseConnected()) return;
  try {
    await AiLogModel.create(params);
  } catch {
    // Never let audit logging break AI or match pipelines.
  }
}

export async function logFallbackAiUsage(params: {
  feature: AiFeature;
  matchId: string;
  status: 'success' | 'blocked';
  latencyMs: number;
  seq?: number;
}): Promise<void> {
  groqRequestManager.recordFallback(params.feature);
  await recordAiLog({
    ...params,
    provider: 'fallback',
  });
}

function computeRetryDelayMs(attempt: number, err: GroqUnavailableError): number {
  const jitter = 0.8 + Math.random() * 0.4;
  if (err.retryAfterMs !== undefined && err.retryAfterMs > 0) {
    return Math.min(MAX_INLINE_RETRY_WAIT_MS, Math.round(err.retryAfterMs * jitter));
  }
  const base = 200 * Math.pow(2, attempt);
  return Math.min(MAX_INLINE_RETRY_WAIT_MS, Math.round(base * jitter));
}

export async function completeWithGroq(
  messages: GroqMessage[],
  options: GroqCompletionOptions,
): Promise<string> {
  const cfg = getGroqConfig();
  if (!cfg.apiKey) {
    if (cfg.keyStatus === 'placeholder' || cfg.keyStatus === 'too_short') {
      logger.warn(
        {
          feature: options.feature,
          matchId: options.matchId,
          keyStatus: cfg.keyStatus,
        },
        'GROQ_API_KEY is invalid or placeholder; falling back',
      );
    }
    throw new GroqUnavailableError('unconfigured', 'GROQ_API_KEY is not configured.', {
      retryable: false,
    });
  }

  const model = options.feature === 'moderation' ? cfg.moderationModel : cfg.model;
  const maxRetries = options.maxRetries ?? 1;
  const timeoutMs = options.timeoutMs ?? cfg.timeoutMs;

  return groqRequestManager.executeWithDedupe(options.feature, options.dedupeKey, async () => {
    const startedAt = Date.now();
    let lastError: unknown;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      let attemptStart = Date.now();
      try {
        const result = await groqRequestManager.schedule(
          options.feature,
          async () => {
            attemptStart = Date.now();
            const rawResult = await activeTransport({
              apiKey: cfg.apiKey!,
              model,
              messages,
              maxTokens: options.maxTokens ?? 140,
              temperature: options.temperature ?? 0.2,
              timeoutMs,
            });
            return typeof rawResult === 'string'
              ? { text: rawResult, rateLimit: undefined }
              : rawResult;
          },
          model,
        );

        const latencyMs = Date.now() - attemptStart;
        groqRequestManager.recordSuccess(options.feature, latencyMs, result.rateLimit, model);
        await recordAiLog({
          feature: options.feature,
          matchId: options.matchId,
          provider: 'groq',
          status: 'success',
          latencyMs,
          seq: options.seq,
        });
        return result.text;
      } catch (error) {
        if (error instanceof GroqManagerRejectionError) {
          const category = error.reason === 'circuit_open' ? 'circuit_open' : 'queue_full';
          throw new GroqUnavailableError(category, error.message, {
            retryable: false,
            retryAfterMs: error.cooldownRemainingMs,
          });
        }

        const attemptLatency = Date.now() - attemptStart;
        const isTimeout =
          (error instanceof GroqUnavailableError && error.code === 'timeout') ||
          (error instanceof Error &&
            (error.name === 'TimeoutError' ||
              error.name === 'AbortError' ||
              error.message.toLowerCase().includes('timeout')));

        if (isTimeout) {
          groqRequestManager.recordTimeout(options.feature, attemptLatency, model);
          const latencyMs = Date.now() - startedAt;
          logger.warn(
            {
              feature: options.feature,
              matchId: options.matchId,
              model,
              latencyMs,
              category: 'timeout',
            },
            'Groq request timed out',
          );
          await recordAiLog({
            feature: options.feature,
            matchId: options.matchId,
            provider: 'groq',
            status: 'timeout',
            latencyMs,
            seq: options.seq,
          });
          throw new GroqUnavailableError('timeout', 'Groq request timed out.', {
            retryable: false,
          });
        }

        const classified =
          error instanceof GroqUnavailableError
            ? error
            : new GroqUnavailableError('error', 'Groq service unavailable.');
        lastError = classified;

        if (classified.code === 'rate_limited') {
          groqRequestManager.recordRateLimit(
            options.feature,
            attemptLatency,
            classified.rateLimit,
            model,
          );
        } else {
          groqRequestManager.recordError(options.feature, attemptLatency, model);
        }

        if (!classified.retryable || groqRequestManager.isCircuitOpen(Date.now(), model)) {
          break;
        }

        if (attempt < maxRetries) {
          const delayMs = computeRetryDelayMs(attempt, classified);
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
      }
    }

    const latencyMs = Date.now() - startedAt;
    const classified =
      lastError instanceof GroqUnavailableError
        ? lastError
        : new GroqUnavailableError('error', 'Groq service unavailable.');

    logger.warn(
      {
        feature: options.feature,
        matchId: options.matchId,
        model,
        latencyMs,
        category: classified.code,
        httpStatus: classified.httpStatus,
        providerCode: classified.providerCode,
        rateLimit: classified.rateLimit,
        detail: sanitizeGroqText(classified.message),
      },
      'Groq request failed',
    );
    await recordAiLog({
      feature: options.feature,
      matchId: options.matchId,
      provider: 'groq',
      status: 'error',
      latencyMs,
      seq: options.seq,
    });

    throw classified;
  });
}
