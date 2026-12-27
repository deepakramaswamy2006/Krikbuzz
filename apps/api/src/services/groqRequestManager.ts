import { randomUUID } from 'node:crypto';
import type { AiFeature } from '../models/AiLog.js';
import { logger } from '../logger.js';
import { redisService, type RedisService } from './redis.js';

export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';
export type RateLimitSubtype = 'rpd' | 'tpm' | 'rpm' | 'unknown';

export interface GroqRateLimitInfo {
  limitRequests?: number;
  remainingRequests?: number;
  resetRequestsMs?: number;
  limitTokens?: number;
  remainingTokens?: number;
  resetTokensMs?: number;
  retryAfterMs?: number;
  limitType: RateLimitSubtype;
  region?: string;
}

export interface GroqManagerConfig {
  globalConcurrency: number;
  minIntervalMs: number;
  maxQueueSize: number;
  maxCommentaryQueueSize: number;
  circuitThreshold: number;
  circuitCooldownMs: number;
  dailyFallbackCooldownMs: number;
  dailyResetBufferMs: number;
  maxDailyCooldownCapMs: number;
}

export interface FeatureMetrics {
  requests: number;
  successes: number;
  rateLimits429: number;
  timeouts: number;
  errors: number;
  fallbacks: number;
  queueRejections: number;
  deduplicated: number;
  totalLatencyMs: number;
  avgLatencyMs: number;
  lastLatencyMs: number | null;
}

export interface GroqMetricsSnapshot {
  circuitState: CircuitState;
  circuitReason: RateLimitSubtype | null;
  circuitResetAt: string | null;
  circuitCooldownRemainingMs: number;
  consecutiveRateLimits: number;
  activeRequests: number;
  queueLength: number;
  distributedCoordination: 'redis_shared' | 'local_only';
  config: GroqManagerConfig;
  lastRateLimit: GroqRateLimitInfo | null;
  features: Record<AiFeature, FeatureMetrics>;
}

const FEATURE_PRIORITY: Record<AiFeature, number> = {
  moderation: 4,
  ask: 3,
  crowd_explanation: 2,
  commentary: 1,
};

function createEmptyFeatureMetrics(): FeatureMetrics {
  return {
    requests: 0,
    successes: 0,
    rateLimits429: 0,
    timeouts: 0,
    errors: 0,
    fallbacks: 0,
    queueRejections: 0,
    deduplicated: 0,
    totalLatencyMs: 0,
    avgLatencyMs: 0,
    lastLatencyMs: null,
  };
}

export function parseDurationToMs(raw: string | null | undefined): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return undefined;

  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const secs = Number(trimmed);
    return Number.isFinite(secs) && secs >= 0 ? Math.round(secs * 1000) : undefined;
  }

  let totalMs = 0;
  let matched = false;
  const pattern = /(\d+(?:\.\d+)?)(ms|h|m|s)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(trimmed)) !== null) {
    matched = true;
    const value = Number(match[1]);
    const unit = match[2];
    if (!Number.isFinite(value) || value < 0) continue;
    if (unit === 'ms') totalMs += value;
    else if (unit === 's') totalMs += value * 1000;
    else if (unit === 'm') totalMs += value * 60_000;
    else if (unit === 'h') totalMs += value * 3_600_000;
  }
  return matched ? Math.round(totalMs) : undefined;
}

export function parseRetryAfterMs(raw: string | null | undefined, now = Date.now()): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;

  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const secs = Number(trimmed);
    return Number.isFinite(secs) && secs >= 0 ? Math.round(secs * 1000) : undefined;
  }

  const parsedDate = Date.parse(trimmed);
  if (!Number.isNaN(parsedDate)) {
    return Math.max(0, parsedDate - now);
  }
  return parseDurationToMs(trimmed);
}

function getHeaderCaseInsensitive(
  headers: Headers | Record<string, string | undefined> | undefined,
  name: string,
): string | undefined {
  if (!headers) return undefined;
  if (typeof (headers as Headers).get === 'function') {
    return (headers as Headers).get(name) ?? undefined;
  }
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers as Record<string, string | undefined>)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

function parseOptionalInt(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const n = Number(raw.trim());
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : undefined;
}

export function extractGroqRateLimitInfo(
  headers?: Headers | Record<string, string | undefined>,
  errorMessage?: string,
): GroqRateLimitInfo {
  const limitRequests = parseOptionalInt(
    getHeaderCaseInsensitive(headers, 'x-ratelimit-limit-requests'),
  );
  const remainingRequests = parseOptionalInt(
    getHeaderCaseInsensitive(headers, 'x-ratelimit-remaining-requests'),
  );
  const resetRequestsMs = parseDurationToMs(
    getHeaderCaseInsensitive(headers, 'x-ratelimit-reset-requests'),
  );
  const limitTokens = parseOptionalInt(
    getHeaderCaseInsensitive(headers, 'x-ratelimit-limit-tokens'),
  );
  const remainingTokens = parseOptionalInt(
    getHeaderCaseInsensitive(headers, 'x-ratelimit-remaining-tokens'),
  );
  const resetTokensMs = parseDurationToMs(
    getHeaderCaseInsensitive(headers, 'x-ratelimit-reset-tokens'),
  );
  const retryAfterMs = parseRetryAfterMs(getHeaderCaseInsensitive(headers, 'retry-after'));
  const region = getHeaderCaseInsensitive(headers, 'x-groq-region');

  const msg = (errorMessage ?? '').toLowerCase();
  let limitType: RateLimitSubtype = 'unknown';
  if (
    msg.includes('requests per day') ||
    msg.includes('rpd') ||
    (remainingRequests === 0 && (resetRequestsMs ?? 0) >= 60_000)
  ) {
    limitType = 'rpd';
  } else if (
    msg.includes('tokens per minute') ||
    msg.includes('tpm') ||
    (remainingTokens !== undefined && remainingTokens <= 150 && (remainingRequests ?? 1) > 0)
  ) {
    limitType = 'tpm';
  } else if (msg.includes('requests per minute') || msg.includes('rpm')) {
    limitType = 'rpm';
  }

  return {
    ...(limitRequests !== undefined ? { limitRequests } : {}),
    ...(remainingRequests !== undefined ? { remainingRequests } : {}),
    ...(resetRequestsMs !== undefined ? { resetRequestsMs } : {}),
    ...(limitTokens !== undefined ? { limitTokens } : {}),
    ...(remainingTokens !== undefined ? { remainingTokens } : {}),
    ...(resetTokensMs !== undefined ? { resetTokensMs } : {}),
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    ...(region ? { region } : {}),
    limitType,
  };
}

export class GroqManagerRejectionError extends Error {
  readonly reason: 'circuit_open' | 'queue_full';
  readonly cooldownRemainingMs?: number;

  constructor(
    reason: 'circuit_open' | 'queue_full',
    message: string,
    cooldownRemainingMs?: number,
  ) {
    super(message);
    this.name = 'GroqManagerRejectionError';
    this.reason = reason;
    this.cooldownRemainingMs = cooldownRemainingMs;
  }
}

interface QueuedTask<T> {
  seqId: number;
  feature: AiFeature;
  model: string;
  priority: number;
  execute: () => Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

interface ModelCircuitEntry {
  circuitState: CircuitState;
  circuitReason: RateLimitSubtype | null;
  openUntil: number;
  consecutiveRateLimits: number;
  halfOpenProbeInFlight: boolean;
}

const DEFAULT_MODEL_KEY = 'default';

function normalizeModelKey(model?: string): string {
  const trimmed = model?.trim();
  return trimmed || DEFAULT_MODEL_KEY;
}

function createEmptyCircuitEntry(): ModelCircuitEntry {
  return {
    circuitState: 'CLOSED',
    circuitReason: null,
    openUntil: 0,
    consecutiveRateLimits: 0,
    halfOpenProbeInFlight: false,
  };
}

function readDefaultManagerConfig(): GroqManagerConfig {
  const num = (key: string, fallback: number, min: number, max: number) => {
    const raw = process.env[key];
    if (raw === undefined) return fallback;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.max(min, Math.min(max, Math.floor(parsed)));
  };

  const isTestEnv = process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST);

  return {
    globalConcurrency: num('AI_GLOBAL_CONCURRENCY', 1, 1, 5),
    minIntervalMs: num('AI_MIN_INTERVAL_MS', isTestEnv ? 0 : 1500, 0, 30_000),
    maxQueueSize: num('AI_QUEUE_MAX_SIZE', 25, 1, 200),
    maxCommentaryQueueSize: num('AI_COMMENTARY_QUEUE_MAX_SIZE', 4, 1, 50),
    circuitThreshold: num('GROQ_CIRCUIT_THRESHOLD', 2, 1, 10),
    circuitCooldownMs: num('GROQ_CIRCUIT_COOLDOWN_MS', isTestEnv ? 100 : 60_000, 20, 600_000),
    dailyFallbackCooldownMs: num(
      'GROQ_DAILY_FALLBACK_COOLDOWN_MS',
      isTestEnv ? 500 : 900_000,
      50,
      86_400_000,
    ),
    dailyResetBufferMs: num('GROQ_DAILY_RESET_BUFFER_MS', isTestEnv ? 10 : 2000, 0, 60_000),
    maxDailyCooldownCapMs: 25 * 3_600_000,
  };
}

export class GroqRequestManager {
  private config: GroqManagerConfig;
  private redis: RedisService;
  private queue: Array<QueuedTask<unknown>> = [];
  private nextSeqId = 1;
  private activeRequests = 0;
  private distributedAcquiring = false;
  private lastDispatchAt = 0;
  private pacingTimer: ReturnType<typeof setTimeout> | null = null;
  private inFlightByDedupeKey = new Map<string, Promise<unknown>>();

  private circuitsByModel = new Map<string, ModelCircuitEntry>();
  private primaryCircuitModel = DEFAULT_MODEL_KEY;
  private lastRateLimit: GroqRateLimitInfo | null = null;

  private features: Record<AiFeature, FeatureMetrics> = {
    commentary: createEmptyFeatureMetrics(),
    ask: createEmptyFeatureMetrics(),
    moderation: createEmptyFeatureMetrics(),
    crowd_explanation: createEmptyFeatureMetrics(),
  };

  constructor(configOverride?: Partial<GroqManagerConfig> & { redis?: RedisService }) {
    const { redis, ...cfg } = configOverride ?? {};
    this.redis = redis ?? redisService;
    this.config = {
      ...readDefaultManagerConfig(),
      ...cfg,
    };
  }

  setRedisService(redis: RedisService): void {
    this.redis = redis;
  }

  configure(override?: Partial<GroqManagerConfig>): void {
    this.config = {
      ...readDefaultManagerConfig(),
      ...override,
    };
  }

  private getOrCreateCircuit(model?: string): ModelCircuitEntry {
    const key = normalizeModelKey(model);
    let entry = this.circuitsByModel.get(key);
    if (!entry) {
      entry = createEmptyCircuitEntry();
      this.circuitsByModel.set(key, entry);
    }
    return entry;
  }

  private getSnapshotCircuitKey(preferredModel?: string): string {
    if (preferredModel && this.circuitsByModel.has(preferredModel)) {
      return preferredModel;
    }
    if (this.circuitsByModel.has(DEFAULT_MODEL_KEY)) {
      return DEFAULT_MODEL_KEY;
    }
    for (const [key, entry] of this.circuitsByModel.entries()) {
      if (entry.circuitState !== 'CLOSED') return key;
    }
    return this.primaryCircuitModel;
  }

  reset(override?: Partial<GroqManagerConfig>): void {
    if (this.pacingTimer) {
      clearTimeout(this.pacingTimer);
      this.pacingTimer = null;
    }
    for (const item of this.queue.splice(0)) {
      item.reject(new GroqManagerRejectionError('queue_full', 'Groq request manager reset.'));
    }
    this.inFlightByDedupeKey.clear();
    this.activeRequests = 0;
    this.distributedAcquiring = false;
    this.lastDispatchAt = 0;
    this.circuitsByModel.clear();
    this.primaryCircuitModel = DEFAULT_MODEL_KEY;
    this.lastRateLimit = null;
    this.features = {
      commentary: createEmptyFeatureMetrics(),
      ask: createEmptyFeatureMetrics(),
      moderation: createEmptyFeatureMetrics(),
      crowd_explanation: createEmptyFeatureMetrics(),
    };
    this.config = {
      ...readDefaultManagerConfig(),
      ...override,
    };
  }

  getCircuitState(
    now = Date.now(),
    model?: string,
  ): { state: CircuitState; cooldownRemainingMs: number } {
    const key = model !== undefined ? normalizeModelKey(model) : this.getSnapshotCircuitKey();
    const entry = this.circuitsByModel.get(key);
    if (!entry) {
      return { state: 'CLOSED', cooldownRemainingMs: 0 };
    }
    if (entry.circuitState === 'OPEN') {
      const remaining = Math.max(0, entry.openUntil - now);
      if (remaining > 0) {
        return { state: 'OPEN', cooldownRemainingMs: remaining };
      }
      entry.circuitState = 'HALF_OPEN';
      entry.halfOpenProbeInFlight = false;
      logger.info({ model: key, to: 'HALF_OPEN' }, 'Groq circuit breaker cooldown elapsed');
    }
    return { state: entry.circuitState, cooldownRemainingMs: 0 };
  }

  isCircuitOpen(now = Date.now(), model?: string): boolean {
    return this.getCircuitState(now, model).state === 'OPEN';
  }

  async executeWithDedupe<T>(
    feature: AiFeature,
    dedupeKey: string | undefined,
    runner: () => Promise<T>,
  ): Promise<T> {
    if (!dedupeKey) {
      return runner();
    }

    const existing = this.inFlightByDedupeKey.get(dedupeKey) as Promise<T> | undefined;
    if (existing) {
      this.features[feature].deduplicated += 1;
      logger.debug({ feature, dedupeKey }, 'Coalesced duplicate Groq request');
      return existing;
    }

    const promise = runner().finally(() => {
      if (this.inFlightByDedupeKey.get(dedupeKey) === promise) {
        this.inFlightByDedupeKey.delete(dedupeKey);
      }
    });
    this.inFlightByDedupeKey.set(dedupeKey, promise);
    return promise;
  }

  schedule<T>(feature: AiFeature, task: () => Promise<T>, model?: string): Promise<T> {
    this.features[feature].requests += 1;
    const modelKey = normalizeModelKey(model);
    if (feature !== 'moderation' && modelKey !== DEFAULT_MODEL_KEY) {
      this.primaryCircuitModel = modelKey;
    }

    const circuit = this.getCircuitState(Date.now(), modelKey);
    const entry = this.circuitsByModel.get(modelKey);
    if (circuit.state === 'OPEN') {
      this.features[feature].queueRejections += 1;
      throw new GroqManagerRejectionError(
        'circuit_open',
        `Groq circuit breaker (${modelKey}) is OPEN for another ${circuit.cooldownRemainingMs}ms.`,
        circuit.cooldownRemainingMs,
      );
    }

    if (
      circuit.state === 'HALF_OPEN' &&
      ((entry?.halfOpenProbeInFlight ?? false) || this.activeRequests > 0)
    ) {
      this.features[feature].queueRejections += 1;
      throw new GroqManagerRejectionError(
        'circuit_open',
        `Groq circuit breaker (${modelKey}) HALF_OPEN probe already in progress.`,
        0,
      );
    }

    if (feature === 'commentary') {
      const queuedCommentary = this.queue.filter((q) => q.feature === 'commentary').length;
      if (queuedCommentary >= this.config.maxCommentaryQueueSize) {
        this.features[feature].queueRejections += 1;
        logger.warn(
          {
            feature,
            queuedCommentary,
            maxCommentaryQueueSize: this.config.maxCommentaryQueueSize,
          },
          'Rejected background commentary request due to queue limit',
        );
        throw new GroqManagerRejectionError(
          'queue_full',
          'Groq commentary queue is at capacity.',
        );
      }
    }

    if (this.queue.length >= this.config.maxQueueSize) {
      this.features[feature].queueRejections += 1;
      logger.warn(
        {
          feature,
          queueLength: this.queue.length,
          maxQueueSize: this.config.maxQueueSize,
        },
        'Rejected Groq request due to global bounded queue capacity',
      );
      throw new GroqManagerRejectionError(
        'queue_full',
        'Groq request queue is at capacity.',
      );
    }

    return new Promise<T>((resolve, reject) => {
      const item: QueuedTask<T> = {
        seqId: this.nextSeqId++,
        feature,
        model: modelKey,
        priority: FEATURE_PRIORITY[feature],
        execute: task,
        resolve,
        reject,
      };
      this.queue.push(item as QueuedTask<unknown>);
      this.queue.sort((a, b) => b.priority - a.priority || a.seqId - b.seqId);
      this.drain();
    });
  }

  private rejectOpenQueuedTasks(now = Date.now()): void {
    const remaining: Array<QueuedTask<unknown>> = [];
    for (const item of this.queue) {
      const circuit = this.getCircuitState(now, item.model);
      if (circuit.state === 'OPEN') {
        this.features[item.feature].queueRejections += 1;
        item.reject(
          new GroqManagerRejectionError(
            'circuit_open',
            `Groq circuit breaker (${item.model}) opened while request was queued.`,
            circuit.cooldownRemainingMs,
          ),
        );
      } else {
        remaining.push(item);
      }
    }
    this.queue = remaining;
  }

  private pickNextEligibleIndex(now = Date.now()): number {
    for (let i = 0; i < this.queue.length; i += 1) {
      const item = this.queue[i];
      const circuit = this.getCircuitState(now, item.model);
      const entry = this.circuitsByModel.get(item.model);
      if (circuit.state === 'OPEN') continue;
      if (
        circuit.state === 'HALF_OPEN' &&
        ((entry?.halfOpenProbeInFlight ?? false) || this.activeRequests > 0)
      ) {
        continue;
      }
      return i;
    }
    return -1;
  }

  private drain(): void {
    if (this.pacingTimer || this.distributedAcquiring) {
      return;
    }

    if (this.redis.isConnected()) {
      void this.drainWithRedis();
      return;
    }

    while (this.queue.length > 0 && this.activeRequests < this.config.globalConcurrency) {
      const now = Date.now();
      this.rejectOpenQueuedTasks(now);
      const nextIndex = this.pickNextEligibleIndex(now);
      if (nextIndex < 0) return;

      const elapsed = this.lastDispatchAt > 0 ? now - this.lastDispatchAt : this.config.minIntervalMs;
      if (elapsed < this.config.minIntervalMs) {
        const waitMs = this.config.minIntervalMs - elapsed;
        this.pacingTimer = setTimeout(() => {
          this.pacingTimer = null;
          this.drain();
        }, waitMs);
        return;
      }

      const [next] = this.queue.splice(nextIndex, 1);
      if (!next) return;

      const circuit = this.getCircuitState(now, next.model);
      const entry = this.getOrCreateCircuit(next.model);
      if (circuit.state === 'HALF_OPEN') {
        entry.halfOpenProbeInFlight = true;
      }
      this.activeRequests += 1;
      this.lastDispatchAt = Date.now();

      void (async () => {
        try {
          const result = await next.execute();
          next.resolve(result);
        } catch (err) {
          next.reject(err);
        } finally {
          this.activeRequests = Math.max(0, this.activeRequests - 1);
          if (entry.circuitState === 'HALF_OPEN') {
            entry.halfOpenProbeInFlight = false;
          }
          this.drain();
        }
      })();
    }
  }

  private async drainWithRedis(): Promise<void> {
    if (this.pacingTimer || this.distributedAcquiring) return;
    this.distributedAcquiring = true;

    try {
      while (this.queue.length > 0 && this.activeRequests < this.config.globalConcurrency) {
        const now = Date.now();
        this.rejectOpenQueuedTasks(now);
        const candidateIdx = this.pickNextEligibleIndex(now);
        if (candidateIdx < 0) return;

        const candidate = this.queue[candidateIdx];
        const candidateModel = candidate.model;
        const candidateCircuit = this.getCircuitState(now, candidateModel);
        const entry = this.getOrCreateCircuit(candidateModel);

        const leaseToken = randomUUID();
        const slot = await this.redis.tryAcquireAiSlot({
          now: Date.now(),
          globalConcurrency: this.config.globalConcurrency,
          minIntervalMs: this.config.minIntervalMs,
          leaseToken,
          leaseTtlMs: 8000,
          model: candidateModel,
        });

        if (slot.status === 'circuit_open') {
          entry.circuitState = 'OPEN';
          entry.openUntil = Date.now() + slot.waitMs;
          if (slot.circuitReason) {
            entry.circuitReason = slot.circuitReason as RateLimitSubtype;
          }
          this.rejectOpenQueuedTasks(Date.now());
          continue;
        }

        if (slot.status === 'wait' || slot.status === 'busy') {
          const delayMs = Math.max(10, Math.min(slot.waitMs || 20, 5000));
          this.pacingTimer = setTimeout(() => {
            this.pacingTimer = null;
            this.drain();
          }, delayMs);
          return;
        }

        // Re-locate in case another item changed index during async Redis await
        const idx = this.queue.indexOf(candidate);
        const acquiredDistributed = slot.status === 'acquired';
        if (idx < 0) {
          if (acquiredDistributed) {
            await this.redis.releaseAiSlot(leaseToken);
          }
          continue;
        }
        const [next] = this.queue.splice(idx, 1);

        if (candidateCircuit.state === 'HALF_OPEN') {
          entry.halfOpenProbeInFlight = true;
        }
        this.activeRequests += 1;
        this.lastDispatchAt = Date.now();

        void (async () => {
          try {
            const result = await next.execute();
            next.resolve(result);
          } catch (err) {
            next.reject(err);
          } finally {
            if (acquiredDistributed) {
              await this.redis.releaseAiSlot(leaseToken);
            }
            this.activeRequests = Math.max(0, this.activeRequests - 1);
            if (entry.circuitState === 'HALF_OPEN') {
              entry.halfOpenProbeInFlight = false;
            }
            this.drain();
          }
        })();
      }
    } finally {
      this.distributedAcquiring = false;
    }
  }

  recordSuccess(
    feature: AiFeature,
    latencyMs: number,
    rateLimit?: GroqRateLimitInfo,
    model?: string,
  ): void {
    const f = this.features[feature];
    f.successes += 1;
    f.totalLatencyMs += latencyMs;
    f.avgLatencyMs = Math.round(f.totalLatencyMs / f.successes);
    f.lastLatencyMs = latencyMs;

    if (rateLimit) {
      this.lastRateLimit = rateLimit;
    }

    const modelKey = normalizeModelKey(model);
    const entry = this.getOrCreateCircuit(modelKey);
    const prev = entry.circuitState;
    entry.consecutiveRateLimits = 0;
    entry.halfOpenProbeInFlight = false;
    if (prev !== 'CLOSED') {
      entry.circuitState = 'CLOSED';
      entry.circuitReason = null;
      entry.openUntil = 0;
      void this.redis.clearSharedAiCircuit(modelKey);
      logger.info({ from: prev, to: 'CLOSED', feature, model: modelKey }, 'Groq circuit breaker recovered');
    }
  }

  recordTimeout(feature: AiFeature, latencyMs: number, model?: string): void {
    const f = this.features[feature];
    f.timeouts += 1;
    f.lastLatencyMs = latencyMs;
    const entry = this.circuitsByModel.get(normalizeModelKey(model));
    if (entry) {
      entry.halfOpenProbeInFlight = false;
    }
  }

  recordRateLimit(
    feature: AiFeature,
    latencyMs: number,
    rateLimit?: GroqRateLimitInfo,
    model?: string,
  ): void {
    const f = this.features[feature];
    f.rateLimits429 += 1;
    f.lastLatencyMs = latencyMs;

    if (rateLimit) {
      this.lastRateLimit = rateLimit;
    }

    const modelKey = normalizeModelKey(model);
    const entry = this.getOrCreateCircuit(modelKey);
    entry.consecutiveRateLimits += 1;
    entry.halfOpenProbeInFlight = false;

    const isDaily = rateLimit?.limitType === 'rpd';
    const shouldTrip =
      entry.circuitState === 'HALF_OPEN' ||
      isDaily ||
      entry.consecutiveRateLimits >= this.config.circuitThreshold;

    if (shouldTrip) {
      let cooldownMs: number;
      if (isDaily) {
        const reportedReset = rateLimit?.resetRequestsMs;
        if (
          reportedReset !== undefined &&
          Number.isFinite(reportedReset) &&
          reportedReset > 0
        ) {
          cooldownMs = Math.min(
            this.config.maxDailyCooldownCapMs,
            reportedReset + this.config.dailyResetBufferMs,
          );
        } else {
          cooldownMs = this.config.dailyFallbackCooldownMs;
        }
      } else {
        const requestedCooldown = Math.max(
          rateLimit?.retryAfterMs ?? 0,
          rateLimit?.limitType === 'tpm' ? (rateLimit.resetTokensMs ?? 0) : 0,
        );
        const maxTransientCap = Math.max(this.config.circuitCooldownMs * 2, 120_000);
        cooldownMs = Math.min(
          maxTransientCap,
          Math.max(this.config.circuitCooldownMs, requestedCooldown),
        );
      }

      const previousState = entry.circuitState;
      entry.circuitState = 'OPEN';
      entry.circuitReason = rateLimit?.limitType ?? 'unknown';
      entry.openUntil = Date.now() + cooldownMs;
      void this.redis.setSharedAiCircuit(entry.openUntil, entry.circuitReason, Date.now(), modelKey);

      logger.warn(
        {
          from: previousState,
          to: 'OPEN',
          feature,
          model: modelKey,
          limitType: entry.circuitReason,
          consecutiveRateLimits: entry.consecutiveRateLimits,
          cooldownMs,
          resetAt: new Date(entry.openUntil).toISOString(),
          rateLimit: this.lastRateLimit,
        },
        'Groq circuit breaker opened after HTTP 429 rate-limit response',
      );
    }
  }

  recordError(feature: AiFeature, latencyMs: number, model?: string): void {
    const f = this.features[feature];
    f.errors += 1;
    f.lastLatencyMs = latencyMs;
    const entry = this.circuitsByModel.get(normalizeModelKey(model));
    if (entry) {
      entry.halfOpenProbeInFlight = false;
    }
  }

  recordFallback(feature: AiFeature): void {
    this.features[feature].fallbacks += 1;
  }

  getMetricsSnapshot(model?: string): GroqMetricsSnapshot {
    const key = model !== undefined ? normalizeModelKey(model) : this.getSnapshotCircuitKey();
    const circuit = this.getCircuitState(Date.now(), key);
    const entry = this.circuitsByModel.get(key);
    const clonedFeatures = {
      commentary: { ...this.features.commentary },
      ask: { ...this.features.ask },
      moderation: { ...this.features.moderation },
      crowd_explanation: { ...this.features.crowd_explanation },
    };
    return {
      circuitState: circuit.state,
      circuitReason: circuit.state === 'CLOSED' ? null : (entry?.circuitReason ?? null),
      circuitResetAt:
        circuit.state === 'OPEN' && entry && entry.openUntil > 0
          ? new Date(entry.openUntil).toISOString()
          : null,
      circuitCooldownRemainingMs: circuit.cooldownRemainingMs,
      consecutiveRateLimits: entry?.consecutiveRateLimits ?? 0,
      activeRequests: this.activeRequests,
      queueLength: this.queue.length,
      distributedCoordination: this.redis.isConnected() ? 'redis_shared' : 'local_only',
      config: { ...this.config },
      lastRateLimit: this.lastRateLimit ? { ...this.lastRateLimit } : null,
      features: clonedFeatures,
    };
  }
}

export const groqRequestManager = new GroqRequestManager();
