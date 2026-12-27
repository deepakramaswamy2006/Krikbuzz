import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { app } from '../src/app.js';
import { AiCommentaryModel } from '../src/models/AiCommentary.js';
import { AiOverPredictionModel } from '../src/models/AiOverPrediction.js';
import { BallModel, serializeBall } from '../src/models/Ball.js';
import { ChatMessageModel } from '../src/models/ChatMessage.js';
import { ensureAiOverPrediction } from '../src/services/aiPrediction.js';
import {
  configureCommentaryBatching,
  enqueueBallCommentary,
  generateCommentaryForBall,
  generateCommentaryForBatch,
  parseBatchCommentaryJson,
  resetCommentaryBatching,
  waitForCommentaryIdle,
} from '../src/services/aiCommentary.js';
import { clearChatRateLimits } from '../src/services/chat.js';
import {
  completeWithGroq,
  getGroqMetricsSnapshot,
  GroqUnavailableError,
  setGroqTransport,
} from '../src/services/groqClient.js';
import {
  extractGroqRateLimitInfo,
  groqRequestManager,
  parseDurationToMs,
  parseRetryAfterMs,
} from '../src/services/groqRequestManager.js';
import { ensureDemoMatch, runDemoSimulationStep } from '../src/services/matchSimulator.js';
import { clearTestDatabase, startTestDatabase, stopTestDatabase } from './helpers/testDb.js';

const TEST_VALID_KEY = 'gsk_mocked_unit_test_secret_000000000000';

async function signupFan(name: string, email: string): Promise<string> {
  const res = await request(app).post('/api/auth/signup').send({
    name,
    email,
    password: 'secure-password-123',
  });
  expect(res.status).toBe(201);
  return res.body.token as string;
}

describe('Groq Request Manager, Rate Limiting, Circuit Breaker & Feature Optimization', () => {
  const originalGroqKey = process.env.GROQ_API_KEY;

  beforeAll(async () => {
    await startTestDatabase();
  }, 60_000);

  beforeEach(async () => {
    vi.useRealTimers();
    await clearTestDatabase();
    clearChatRateLimits();
    groqRequestManager.reset();
    resetCommentaryBatching();
    setGroqTransport(null);
    delete process.env.GROQ_API_KEY;
    await ensureDemoMatch();
  });

  afterEach(async () => {
    vi.useRealTimers();
    await waitForCommentaryIdle();
    groqRequestManager.reset();
    resetCommentaryBatching();
    setGroqTransport(null);
    if (originalGroqKey === undefined) {
      delete process.env.GROQ_API_KEY;
    } else {
      process.env.GROQ_API_KEY = originalGroqKey;
    }
  });

  afterAll(async () => {
    await stopTestDatabase();
  });

  it('parses Retry-After and Groq x-ratelimit-* headers accurately across RPM, TPM, and RPD limits', () => {
    expect(parseDurationToMs('187ms')).toBe(187);
    expect(parseDurationToMs('1.5s')).toBe(1500);
    expect(parseDurationToMs('2m10s')).toBe(130_000);
    expect(parseDurationToMs('10h19m12s')).toBe((10 * 3600 + 19 * 60 + 12) * 1000);
    expect(parseRetryAfterMs('3')).toBe(3000);

    const futureDate = new Date(Date.now() + 4500).toUTCString();
    const parsedDateWait = parseRetryAfterMs(futureDate, Date.now());
    expect(parsedDateWait).toBeGreaterThanOrEqual(3000);
    expect(parsedDateWait).toBeLessThanOrEqual(5500);

    const rpdInfo = extractGroqRateLimitInfo(
      {
        'x-groq-region': 'bom',
        'x-ratelimit-limit-requests': '100',
        'x-ratelimit-remaining-requests': '0',
        'x-ratelimit-reset-requests': '10h19m12s',
        'x-ratelimit-limit-tokens': '8000',
        'x-ratelimit-remaining-tokens': '7975',
        'x-ratelimit-reset-tokens': '187ms',
        'retry-after': '5',
      },
      'Rate limit reached for model on requests per day (RPD)',
    );
    expect(rpdInfo).toMatchObject({
      region: 'bom',
      limitRequests: 100,
      remainingRequests: 0,
      limitTokens: 8000,
      remainingTokens: 7975,
      retryAfterMs: 5000,
      limitType: 'rpd',
    });

    const tpmInfo = extractGroqRateLimitInfo(
      {
        'x-ratelimit-limit-requests': '100',
        'x-ratelimit-remaining-requests': '57',
        'x-ratelimit-remaining-tokens': '40',
        'x-ratelimit-reset-tokens': '650ms',
      },
      'Rate limit reached on tokens per minute (TPM)',
    );
    expect(tpmInfo.limitType).toBe('tpm');
    expect(tpmInfo.resetTokensMs).toBe(650);
  });

  it('respects Retry-After on HTTP 429, activates circuit breaker on repeated 429s, and auto-recovers after cooldown', async () => {
    process.env.GROQ_API_KEY = TEST_VALID_KEY;
    groqRequestManager.reset({
      globalConcurrency: 1,
      minIntervalMs: 0,
      circuitThreshold: 2,
      circuitCooldownMs: 90,
      dailyFallbackCooldownMs: 200,
    });

    // 1) Transient TPM 429 with Retry-After succeeds on inline retry without opening circuit
    let attempts = 0;
    setGroqTransport(async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new GroqUnavailableError('rate_limited', 'TPM limit hit', {
          httpStatus: 429,
          providerCode: 'rate_limit_exceeded',
          retryable: true,
          retryAfterMs: 30,
          rateLimit: { limitType: 'tpm', retryAfterMs: 30, remainingTokens: 10 },
        });
      }
      return { text: 'Recovered after Retry-After', rateLimit: { limitType: 'unknown', remainingRequests: 56 } };
    });

    const t0 = Date.now();
    const okText = await completeWithGroq([{ role: 'user', content: 'Hi' }], {
      feature: 'ask',
      matchId: 'demo',
      maxRetries: 1,
    });
    expect(okText).toBe('Recovered after Retry-After');
    expect(attempts).toBe(2);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(20);
    expect(getGroqMetricsSnapshot().circuitState).toBe('CLOSED');

    // 2) Repeated 429s trip circuit breaker OPEN and suppress transport calls until cooldown elapses
    let blockedCalls = 0;
    setGroqTransport(async () => {
      blockedCalls += 1;
      throw new GroqUnavailableError('rate_limited', 'Rate limit exceeded', {
        httpStatus: 429,
        providerCode: 'rate_limit_exceeded',
        retryable: true,
        retryAfterMs: 20,
        rateLimit: { limitType: 'rpm', retryAfterMs: 20 },
      });
    });

    await expect(
      completeWithGroq([{ role: 'user', content: 'Probe 1' }], {
        feature: 'ask',
        matchId: 'demo',
        maxRetries: 1,
      }),
    ).rejects.toMatchObject({ code: 'rate_limited' });
    expect(blockedCalls).toBe(2); // Attempt 0 (1/2) + Attempt 1 (2/2) trips OPEN immediately

    const metricsOpen = getGroqMetricsSnapshot();
    expect(metricsOpen.circuitState).toBe('OPEN');
    expect(metricsOpen.features.ask.rateLimits429).toBe(3);

    // Call during OPEN state fails immediately without touching transport
    const beforeCooldownCalls = blockedCalls;
    await expect(
      completeWithGroq([{ role: 'user', content: 'Blocked during cooldown' }], {
        feature: 'ask',
        matchId: 'demo',
      }),
    ).rejects.toMatchObject({ code: 'circuit_open' });
    expect(blockedCalls).toBe(beforeCooldownCalls);

    // Wait past cooldown (90ms) => HALF_OPEN probe succeeds => transitions back to CLOSED
    await new Promise((r) => setTimeout(r, 110));
    setGroqTransport(async () => 'Healthy again after cooldown');
    const recovered = await completeWithGroq([{ role: 'user', content: 'Probe recover' }], {
      feature: 'ask',
      matchId: 'demo',
    });
    expect(recovered).toBe('Healthy again after cooldown');
    expect(getGroqMetricsSnapshot().circuitState).toBe('CLOSED');
  });

  it('enforces global concurrency limits, pacing intervals, feature priorities, duplicate coalescing, and bounded queue capacity', async () => {
    process.env.GROQ_API_KEY = TEST_VALID_KEY;
    groqRequestManager.reset({
      globalConcurrency: 1,
      minIntervalMs: 35,
      maxQueueSize: 4,
      maxCommentaryQueueSize: 2,
      circuitThreshold: 5,
      circuitCooldownMs: 200,
    });

    let activeCount = 0;
    let maxObservedConcurrency = 0;
    const executedOrder: string[] = [];

    setGroqTransport(async ({ messages }) => {
      activeCount += 1;
      maxObservedConcurrency = Math.max(maxObservedConcurrency, activeCount);
      const label = messages[0].content;
      executedOrder.push(label);
      await new Promise((r) => setTimeout(r, 20));
      activeCount -= 1;
      return `ok:${label}`;
    });

    // Queue multiple requests of varying priorities and a duplicate dedupeKey
    const p1 = completeWithGroq([{ role: 'user', content: 'c1' }], {
      feature: 'commentary',
      matchId: 'demo',
      maxRetries: 0,
    });
    const p2 = completeWithGroq([{ role: 'user', content: 'c2' }], {
      feature: 'commentary',
      matchId: 'demo',
      maxRetries: 0,
    });
    // Excess commentary beyond maxCommentaryQueueSize=2 (with c1 executing + c2 queued or 3 queued)
    const p3 = completeWithGroq([{ role: 'user', content: 'c3' }], {
      feature: 'commentary',
      matchId: 'demo',
      maxRetries: 0,
    });
    const p4Overflow = completeWithGroq([{ role: 'user', content: 'c4' }], {
      feature: 'commentary',
      matchId: 'demo',
      maxRetries: 0,
    });
    // Higher priority ask & moderation overtake remaining queued commentary!
    const pMod = completeWithGroq([{ role: 'user', content: 'mod' }], {
      feature: 'moderation',
      matchId: 'demo',
      maxRetries: 0,
    });
    const pAsk1 = completeWithGroq([{ role: 'user', content: 'ask-dup' }], {
      feature: 'ask',
      matchId: 'demo',
      maxRetries: 0,
      dedupeKey: 'ask:same',
    });
    const pAsk2 = completeWithGroq([{ role: 'user', content: 'ask-dup' }], {
      feature: 'ask',
      matchId: 'demo',
      maxRetries: 0,
      dedupeKey: 'ask:same',
    });

    await expect(p4Overflow).rejects.toMatchObject({ code: 'queue_full' });
    const results = await Promise.all([p1, p2, p3, pMod, pAsk1, pAsk2]);
    expect(results[3]).toBe('ok:mod');
    expect(results[4]).toBe('ok:ask-dup');
    expect(results[5]).toBe('ok:ask-dup');

    expect(maxObservedConcurrency).toBe(1);
    // Once c1 starts immediately, queued moderation runs BEFORE queued c2/c3/ask
    expect(executedOrder[0]).toBe('c1');
    expect(executedOrder[1]).toBe('mod');
    expect(executedOrder.indexOf('ask-dup')).toBeLessThan(executedOrder.indexOf('c3'));

    const snapshot = getGroqMetricsSnapshot();
    expect(snapshot.features.commentary.queueRejections).toBe(1);
    expect(snapshot.features.ask.deduplicated).toBe(1);
    expect(snapshot.features.moderation.successes).toBe(1);
  });

  it('uses commentary fallback cleanly during rate-limit cooldown, caches Crowd vs AI explanations, informs Ask Match users on rate limit, and fails closed in chat moderation', async () => {
    const step = await runDemoSimulationStep(20, { skipReconcile: true });
    expect(step.lastSeq).toBe(1);

    const fanToken = await signupFan('Resilience Fan', 'resilience.fan@example.com');

    // 1) Crowd vs AI caching: second concurrent or sequential call for same over never hits Groq twice
    await AiOverPredictionModel.deleteMany({ matchId: 'demo', innings: 1, over: 1 });
    process.env.GROQ_API_KEY = TEST_VALID_KEY;
    groqRequestManager.reset({ minIntervalMs: 0, circuitThreshold: 1, circuitCooldownMs: 250 });

    let crowdCalls = 0;
    setGroqTransport(async () => {
      crowdCalls += 1;
      await new Promise((r) => setTimeout(r, 20));
      return 'Historical innings tempo points toward balanced scoring in the next over.';
    });

    const [crowd1, crowd2] = await Promise.all([
      ensureAiOverPrediction({
        matchId: 'demo',
        simulationCycle: 1,
        innings: 1,
        over: 1,
        maxOvers: 20,
        currentWickets: 0,
      }),
      ensureAiOverPrediction({
        matchId: 'demo',
        simulationCycle: 1,
        innings: 1,
        over: 1,
        maxOvers: 20,
        currentWickets: 0,
      }),
    ]);
    expect(crowdCalls).toBe(1);
    expect(crowd1.bucket).toBe(crowd2.bucket);
    expect(await AiOverPredictionModel.countDocuments({ matchId: 'demo', over: 1 })).toBe(1);

    // 2) Trigger HTTP 429 rate-limit -> circuit breaker OPEN
    setGroqTransport(async () => {
      throw new GroqUnavailableError('rate_limited', 'Daily RPD limit reached', {
        httpStatus: 429,
        providerCode: 'rate_limit_exceeded',
        retryable: false,
        rateLimit: { limitType: 'rpd', remainingRequests: 0, resetRequestsMs: 250 },
      });
    });

    // Commentary on persisted ball trips cooldown/falls back deterministically with 1 stored doc
    let commBallCalls = 0;
    const prevTransport = setGroqTransport;
    prevTransport(async () => {
      commBallCalls += 1;
      throw new GroqUnavailableError('rate_limited', 'Daily RPD limit reached', {
        httpStatus: 429,
        providerCode: 'rate_limit_exceeded',
        retryable: false,
        rateLimit: { limitType: 'rpd', remainingRequests: 0, resetRequestsMs: 250 },
      });
    });

    const b2Step = await runDemoSimulationStep(20, {
      skipReconcile: true,
      onBallPersisted: async () => {},
    });
    expect(b2Step.lastSeq).toBe(2);
    const { BallModel, serializeBall } = await import('../src/models/Ball.js');
    const ball2Doc = await BallModel.findOne({ matchId: 'demo', seq: 2 }).lean();
    expect(ball2Doc).not.toBeNull();
    const ball2Event = serializeBall(ball2Doc!);

    const comm = await generateCommentaryForBall(ball2Event, { emitWs: false });
    expect(comm?.source).toBe('fallback');
    expect(commBallCalls).toBe(1);
    expect(getGroqMetricsSnapshot().circuitState).toBe('OPEN');
    expect(await AiCommentaryModel.countDocuments({ matchId: 'demo', seq: 2 })).toBe(1);

    // Next ball while OPEN should skip transport completely and still save 1 deterministic fallback
    await runDemoSimulationStep(20, { skipReconcile: true });
    const ball3Doc = await BallModel.findOne({ matchId: 'demo', seq: 3 }).lean();
    const comm3 = await generateCommentaryForBall(serializeBall(ball3Doc!), { emitWs: false });
    expect(comm3?.source).toBe('fallback');
    expect(commBallCalls).toBe(1); // Did NOT call Groq again during cooldown!

    // 3) Ask Match during rate-limit cooldown gives clear temporary notice + grounded DB facts (never fabricates)
    const askRes = await request(app)
      .post('/api/matches/demo/ask')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ question: 'What is the current score?' });
    expect(askRes.status).toBe(200);
    expect(askRes.body.source).toBe('deterministic');
    expect(askRes.body.grounded).toBe(true);
    expect(askRes.body.answer).toContain('Coastal Strikers');
    expect(askRes.body.answer).toMatch(/temporarily rate-limited|temporarily unavailable/i);

    const openAskRes = await request(app)
      .post('/api/matches/demo/ask')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ question: 'Summarize momentum in prose please' });
    expect(openAskRes.status).toBe(200);
    expect(openAskRes.body.source).toBe('deterministic');
    expect(openAskRes.body.answer).toMatch(/temporarily unavailable due to provider rate limits/i);

    // 4) Chat moderation MUST fail closed with 503 during rate limit / circuit-open and never save/broadcast
    const chatRes = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: 'Great shot through covers!' });
    expect(chatRes.status).toBe(503);
    expect(await ChatMessageModel.countDocuments({ matchId: 'demo' })).toBe(0);

    // Deterministic toxic check still blocks with 422 even when Groq is OPEN
    const toxicChatRes = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: 'go die asshole' });
    expect(toxicChatRes.status).toBe(422);
    expect(await ChatMessageModel.countDocuments({ matchId: 'demo' })).toBe(0);
  });

  it('keeps circuit OPEN until after multi-hour RPD reset without half-open probes, handles missing RPD reset headers, and retains short TPM cooldown', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-27T12:00:00.000Z'));

    process.env.GROQ_API_KEY = TEST_VALID_KEY;
    groqRequestManager.reset({
      minIntervalMs: 0,
      circuitThreshold: 2,
      circuitCooldownMs: 120,
      dailyFallbackCooldownMs: 900_000,
      dailyResetBufferMs: 2000,
    });

    // 1) Multi-hour RPD reset (10h19m12s) holds circuit OPEN past 5 minutes and hours 1..10
    let probeCalls = 0;
    const expectedResetMs = (10 * 3600 + 19 * 60 + 12) * 1000;
    setGroqTransport(async () => {
      probeCalls += 1;
      throw new GroqUnavailableError('rate_limited', 'RPD limit reached', {
        httpStatus: 429,
        providerCode: 'rate_limit_exceeded',
        retryable: false,
        rateLimit: {
          limitType: 'rpd',
          remainingRequests: 0,
          resetRequestsMs: expectedResetMs,
        },
      });
    });

    await expect(
      completeWithGroq([{ role: 'user', content: 'Initial RPD hit' }], {
        feature: 'ask',
        matchId: 'demo',
      }),
    ).rejects.toMatchObject({ code: 'rate_limited' });
    expect(probeCalls).toBe(1);

    const snapAtTrip = getGroqMetricsSnapshot();
    expect(snapAtTrip.circuitState).toBe('OPEN');
    expect(snapAtTrip.circuitReason).toBe('rpd');
    expect(snapAtTrip.circuitCooldownRemainingMs).toBe(expectedResetMs + 2000);
    expect(snapAtTrip.circuitResetAt).toBe(
      new Date(Date.now() + expectedResetMs + 2000).toISOString(),
    );

    // Advance 5 minutes -> must STILL be OPEN (no 5-min cap) and no half-open probe!
    vi.advanceTimersByTime(5 * 60_000);
    expect(getGroqMetricsSnapshot().circuitState).toBe('OPEN');
    await expect(
      completeWithGroq([{ role: 'user', content: 'At 5m' }], {
        feature: 'ask',
        matchId: 'demo',
      }),
    ).rejects.toMatchObject({ code: 'circuit_open' });
    expect(probeCalls).toBe(1);

    // Advance another 10 hours (total 10h05m < 10h19m14s) -> STILL OPEN, zero probes
    vi.advanceTimersByTime(10 * 3600_000);
    expect(getGroqMetricsSnapshot().circuitState).toBe('OPEN');
    await expect(
      completeWithGroq([{ role: 'user', content: 'At 10h05m' }], {
        feature: 'ask',
        matchId: 'demo',
      }),
    ).rejects.toMatchObject({ code: 'circuit_open' });
    expect(probeCalls).toBe(1);

    // Advance past remaining ~14m14s -> recovers cleanly via HALF_OPEN probe to CLOSED
    vi.advanceTimersByTime(15 * 60_000);
    expect(getGroqMetricsSnapshot().circuitState).toBe('HALF_OPEN');

    setGroqTransport(async () => 'Post-daily-reset completion ok');
    const afterDailyReset = await completeWithGroq([{ role: 'user', content: 'Recover' }], {
      feature: 'ask',
      matchId: 'demo',
    });
    expect(afterDailyReset).toBe('Post-daily-reset completion ok');
    expect(getGroqMetricsSnapshot().circuitState).toBe('CLOSED');

    // 2) Missing or malformed reset header on RPD uses bounded dailyFallbackCooldownMs safely
    const malformedRpdHeaders = extractGroqRateLimitInfo(
      {
        'x-ratelimit-remaining-requests': '0',
        'x-ratelimit-reset-requests': 'not-a-duration',
      },
      'Rate limit reached for requests per day (RPD)',
    );
    expect(malformedRpdHeaders.limitType).toBe('rpd');
    expect(malformedRpdHeaders.resetRequestsMs).toBeUndefined();

    groqRequestManager.recordRateLimit('commentary', 25, malformedRpdHeaders);
    const fallbackSnap = getGroqMetricsSnapshot();
    expect(fallbackSnap.circuitState).toBe('OPEN');
    expect(fallbackSnap.circuitCooldownRemainingMs).toBe(900_000);

    // 3) Shorter TPM cooldown behavior remains short
    groqRequestManager.reset({
      minIntervalMs: 0,
      circuitThreshold: 2,
      circuitCooldownMs: 120,
    });
    setGroqTransport(async () => {
      throw new GroqUnavailableError('rate_limited', 'TPM limit exceeded', {
        httpStatus: 429,
        providerCode: 'rate_limit_exceeded',
        retryable: true,
        retryAfterMs: 40,
        rateLimit: { limitType: 'tpm', remainingTokens: 0, resetTokensMs: 150 },
      });
    });

    await expect(
      completeWithGroq([{ role: 'user', content: 'TPM hit' }], {
        feature: 'ask',
        matchId: 'demo',
        maxRetries: 1,
      }),
    ).rejects.toMatchObject({ code: 'rate_limited' });

    const tpmSnap = getGroqMetricsSnapshot();
    expect(tpmSnap.circuitState).toBe('OPEN');
    expect(tpmSnap.circuitReason).toBe('tpm');
    expect(tpmSnap.circuitCooldownRemainingMs).toBeLessThanOrEqual(200);

    vi.advanceTimersByTime(160);
    setGroqTransport(async () => 'TPM recovered');
    const tpmRecovered = await completeWithGroq([{ role: 'user', content: 'TPM recover' }], {
      feature: 'ask',
      matchId: 'demo',
    });
    expect(tpmRecovered).toBe('TPM recovered');
    expect(getGroqMetricsSnapshot().circuitState).toBe('CLOSED');
  });

  it('batches multiple queued balls into one Groq request with strict seq-keyed mapping and per-ball fallback on partial/malformed output', async () => {
    process.env.GROQ_API_KEY = TEST_VALID_KEY;
    groqRequestManager.reset({ minIntervalMs: 0 });
    configureCommentaryBatching({ batchSize: 3, batchWindowMs: 40 });

    for (let i = 0; i < 3; i += 1) {
      await runDemoSimulationStep(20, { skipReconcile: true });
    }
    const ballDocs = await BallModel.find({ matchId: 'demo' }).sort({ seq: 1 }).lean();
    expect(ballDocs).toHaveLength(3);
    const balls = ballDocs.map((d) => serializeBall(d));

    let batchRequestCount = 0;
    setGroqTransport(async () => {
      batchRequestCount += 1;
      return JSON.stringify({
        items: [
          { seq: 1, commentary: 'Ball one driven cleanly through extra cover.' },
          { seq: 2, commentary: 'Ball two defended watchfully on the front foot.' },
          { seq: 3, commentary: 'Ball three flicked crisply past mid-wicket.' },
        ],
      });
    });

    for (const b of balls) {
      enqueueBallCommentary(b);
    }
    await waitForCommentaryIdle();

    expect(batchRequestCount).toBe(1);
    const stored = await AiCommentaryModel.find({ matchId: 'demo' }).sort({ seq: 1 }).lean();
    expect(stored).toHaveLength(3);
    expect(stored[0]).toMatchObject({
      seq: 1,
      source: 'groq',
      commentary: 'Ball one driven cleanly through extra cover.',
    });
    expect(stored[1]).toMatchObject({
      seq: 2,
      source: 'groq',
      commentary: 'Ball two defended watchfully on the front foot.',
    });
    expect(stored[2]).toMatchObject({
      seq: 3,
      source: 'groq',
      commentary: 'Ball three flicked crisply past mid-wicket.',
    });

    // Guard check: parseBatchCommentaryJson drops duplicated or unexpected seqs rather than shifting mapping
    const expectedSet = new Set([4, 5, 6]);
    const partialParsed = parseBatchCommentaryJson(
      JSON.stringify({
        items: [
          { seq: 4, commentary: 'Duplicate first entry should drop.' },
          { seq: 4, commentary: 'Duplicate second entry triggers drop.' },
          { seq: 6, commentary: 'Exact seq six commentary stays valid.' },
          { seq: 999, commentary: 'Out of batch seq is ignored.' },
        ],
      }),
      expectedSet,
    );
    expect(partialParsed.has(4)).toBe(false);
    expect(partialParsed.has(5)).toBe(false);
    expect(partialParsed.get(6)).toBe('Exact seq six commentary stays valid.');
    expect(partialParsed.has(999)).toBe(false);

    // Partial LLM batch response triggers deterministic fallback for unmapped balls 4 & 5 while preserving seq 6
    for (let i = 0; i < 3; i += 1) {
      await runDemoSimulationStep(20, { skipReconcile: true });
    }
    const nextDocs = await BallModel.find({ matchId: 'demo', seq: { $gte: 4 } })
      .sort({ seq: 1 })
      .lean();
    const nextBalls = nextDocs.map((d) => serializeBall(d));

    setGroqTransport(async () =>
      JSON.stringify({
        items: [
          { seq: 4, commentary: 'Dup A.' },
          { seq: 4, commentary: 'Dup B.' },
          { seq: 6, commentary: 'Clean single tucked behind square leg on six.' },
        ],
      }),
    );

    const mixedResults = await generateCommentaryForBatch(nextBalls, { emitWs: false });
    expect(mixedResults).toHaveLength(3);
    expect(mixedResults.find((c) => c.seq === 4)?.source).toBe('fallback');
    expect(mixedResults.find((c) => c.seq === 5)?.source).toBe('fallback');
    expect(mixedResults.find((c) => c.seq === 6)).toMatchObject({
      seq: 6,
      source: 'groq',
      commentary: 'Clean single tucked behind square leg on six.',
    });
  });

  it('isolates GROQ_MODERATION_MODEL circuit state so commentary RPD exhaustion on GROQ_MODEL does not lock out chat moderation', async () => {
    process.env.GROQ_API_KEY = TEST_VALID_KEY;
    const origModel = process.env.GROQ_MODEL;
    const origModModel = process.env.GROQ_MODERATION_MODEL;
    process.env.GROQ_MODEL = 'qwen/qwen3.8-27b';
    process.env.GROQ_MODERATION_MODEL = 'openai/gpt-oss-safeguard-20b';

    try {
      groqRequestManager.reset({ minIntervalMs: 0, circuitThreshold: 1 });
      const fanToken = await signupFan('Mod Isolated Fan', 'mod.isolated@example.com');

      const seenModels: string[] = [];
      setGroqTransport(async ({ model }) => {
        seenModels.push(model);
        if (model === 'qwen/qwen3.8-27b') {
          throw new GroqUnavailableError('rate_limited', 'RPD reached for qwen/qwen3.8-27b', {
            httpStatus: 429,
            providerCode: 'rate_limit_exceeded',
            retryable: false,
            rateLimit: {
              limitRequests: 100,
              remainingRequests: 0,
              resetRequestsMs: 12 * 3_600_000,
              limitType: 'rpd',
            },
          });
        }
        return 'SAFE';
      });

      // Trigger RPD exhaustion on commentary model -> opens qwen/qwen3.8-27b circuit
      await expect(
        completeWithGroq([{ role: 'user', content: 'Ball 1 summary' }], {
          feature: 'commentary',
          matchId: 'demo',
          maxRetries: 0,
        }),
      ).rejects.toMatchObject({ code: 'rate_limited' });

      expect(groqRequestManager.isCircuitOpen(Date.now(), 'qwen/qwen3.8-27b')).toBe(true);
      expect(groqRequestManager.isCircuitOpen(Date.now(), 'openai/gpt-oss-safeguard-20b')).toBe(
        false,
      );

      // Chat moderation routes via GROQ_MODERATION_MODEL and still succeeds!
      const chatRes = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fanToken}`)
        .send({ text: 'Awesome powerplay hit!' });
      expect(chatRes.status).toBe(201);
      expect(chatRes.body.message.text).toBe('Awesome powerplay hit!');
      expect(seenModels).toContain('openai/gpt-oss-safeguard-20b');
    } finally {
      if (origModel === undefined) delete process.env.GROQ_MODEL;
      else process.env.GROQ_MODEL = origModel;
      if (origModModel === undefined) delete process.env.GROQ_MODERATION_MODEL;
      else process.env.GROQ_MODERATION_MODEL = origModModel;
    }
  });
});
