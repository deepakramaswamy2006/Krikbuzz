import http from 'node:http';
import express from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { WebSocket } from 'ws';
import { wsServerEventSchema, type WsServerEvent } from '@krikbuzz/shared';
import { app } from '../src/app.js';
import { createAuthRateLimiter } from '../src/middleware/rateLimit.middleware.js';
import { ensureDemoMatch } from '../src/services/matchSimulator.js';
import {
  clearLocalRateLimiters,
  consumeRateLimit,
} from '../src/services/rateLimiter.js';
import {
  InMemoryRedisCluster,
  RedisService,
  redisService,
} from '../src/services/redis.js';
import { GroqRequestManager } from '../src/services/groqRequestManager.js';
import { SimulatorLeaseManager } from '../src/services/simulatorLease.js';
import { MatchWebSocketHub } from '../src/ws/matchHub.js';
import {
  clearTestDatabase,
  startTestDatabase,
  stopTestDatabase,
} from './helpers/testDb.js';

async function signupUser(name: string, email: string): Promise<{ token: string; id: string }> {
  const res = await request(app).post('/api/auth/signup').send({
    name,
    email,
    password: 'secure-password-123',
  });
  expect(res.status).toBe(201);
  return { token: res.body.token as string, id: res.body.user.id as string };
}

function connectClient(url: string) {
  const ws = new WebSocket(url);
  const events: WsServerEvent[] = [];
  const waiters: Array<() => void> = [];

  ws.on('message', (data) => {
    events.push(wsServerEventSchema.parse(JSON.parse(String(data))));
    for (const resolve of waiters.splice(0)) resolve();
  });

  const waitForOpen = () =>
    new Promise<void>((resolve, reject) => {
      if (ws.readyState === WebSocket.OPEN) {
        resolve();
        return;
      }
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });

  const sendAuth = (token: string) => {
    ws.send(JSON.stringify({ type: 'auth', token }));
  };

  const waitForEvent = (
    predicate: (ev: WsServerEvent) => boolean,
    timeoutMs = 3000,
  ) =>
    new Promise<WsServerEvent>((resolve, reject) => {
      const existing = events.find(predicate);
      if (existing) {
        resolve(existing);
        return;
      }
      const timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for event. Saw: ${JSON.stringify(events)}`));
      }, timeoutMs);
      const check = () => {
        const hit = events.find(predicate);
        if (hit) {
          clearTimeout(timer);
          resolve(hit);
        } else {
          waiters.push(check);
        }
      };
      waiters.push(check);
    });

  const close = () =>
    new Promise<void>((resolve) => {
      if (ws.readyState === WebSocket.CLOSED) {
        resolve();
        return;
      }
      ws.once('close', () => resolve());
      ws.close();
    });

  return { events, waitForOpen, sendAuth, waitForEvent, close };
}

describe('Phase 8.2 Redis Infrastructure & Distributed Coordination', () => {
  beforeAll(async () => {
    await startTestDatabase();
  }, 60_000);

  beforeEach(async () => {
    await clearTestDatabase();
    clearLocalRateLimiters();
    redisService.resetForTests();
    await ensureDemoMatch();
  });

  afterEach(async () => {
    await redisService.shutdown();
    redisService.resetForTests();
  });

  afterAll(async () => {
    await stopTestDatabase();
  });

  it('supports Redis-disabled local development, Redis outage recovery, and graceful shutdown cleanly', async () => {
    const origUrl = process.env.REDIS_URL;
    delete process.env.REDIS_URL;

    try {
      // 1) Disabled without REDIS_URL
      expect(await redisService.initialize()).toBe('disabled');
      const readyDisabled = await request(app).get('/api/ready');
      expect(readyDisabled.status).toBe(200);
      expect(readyDisabled.body).toEqual({
        database: 'connected',
        redis: 'disabled',
        redisLatencyMs: null,
        pubsub: 'disabled',
      });

      // 2) Simulated Redis outage on startup does NOT crash API, reports unavailable, then recovers
      const cluster = new InMemoryRedisCluster();
      cluster.setDown(true);
      redisService.setAdapterFactory(() => cluster.createAdapter());

      expect(await redisService.initialize()).toBe('unavailable');
      const readyDown = await request(app).get('/api/ready');
      expect(readyDown.status).toBe(200);
      expect(readyDown.body.database).toBe('connected');
      expect(readyDown.body.redis).toBe('unavailable');
      expect(redisService.getStatusSnapshot().errorCount).toBeGreaterThanOrEqual(1);

      // Recovery
      cluster.setDown(false);
      await redisService.shutdown();
      expect(await redisService.initialize()).toBe('connected');
      const readyUp = await request(app).get('/api/ready');
      expect(readyUp.status).toBe(200);
      expect(readyUp.body.redis).toBe('connected');
      expect(typeof readyUp.body.redisLatencyMs).toBe('number');

      // Graceful shutdown
      await redisService.shutdown();
      expect(redisService.getStatusSnapshot().state).toBe('unavailable');
    } finally {
      if (origUrl === undefined) delete process.env.REDIS_URL;
      else process.env.REDIS_URL = origUrl;
    }
  });

  it('broadcasts balls, match events, and private user/room events across two independent WS hubs without loops or duplicates', async () => {
    const cluster = new InMemoryRedisCluster();
    const redisA = new RedisService();
    const redisB = new RedisService();
    redisA.setAdapterFactory(() => cluster.createAdapter());
    redisB.setAdapterFactory(() => cluster.createAdapter());
    expect(await redisA.initialize()).toBe('connected');
    expect(await redisB.initialize()).toBe('connected');

    const hubA = new MatchWebSocketHub();
    const hubB = new MatchWebSocketHub();
    await hubA.attachRedisPubSub(redisA);
    await hubB.attachRedisPubSub(redisB);

    let redisBPublishCalls = 0;
    const origPublishB = redisB.publish.bind(redisB);
    redisB.publish = async (ch, payload) => {
      redisBPublishCalls += 1;
      return origPublishB(ch, payload);
    };

    const serverA = http.createServer();
    const serverB = http.createServer();
    hubA.attach(serverA);
    hubB.attach(serverB);
    await new Promise<void>((resolve) => serverA.listen(0, '127.0.0.1', resolve));
    await new Promise<void>((resolve) => serverB.listen(0, '127.0.0.1', resolve));
    const portA = (serverA.address() as { port: number }).port;
    const portB = (serverB.address() as { port: number }).port;

    const alice = await signupUser('Alice Fan', 'alice.pubsub@example.com');
    const bob = await signupUser('Bob Fan', 'bob.pubsub@example.com');

    const clientA = connectClient(`ws://127.0.0.1:${portA}/ws?matchId=demo&since=0`);
    const clientAliceB = connectClient(`ws://127.0.0.1:${portB}/ws?matchId=demo&since=0`);
    const clientBobB = connectClient(`ws://127.0.0.1:${portB}/ws?matchId=demo&since=0`);

    try {
      await Promise.all([
        clientA.waitForOpen(),
        clientAliceB.waitForOpen(),
        clientBobB.waitForOpen(),
      ]);
      clientAliceB.sendAuth(alice.token);
      clientBobB.sendAuth(bob.token);
      await new Promise((r) => setTimeout(r, 80));

      // Publish ball on Hub A -> both Hub A and Hub B clients receive it
      const sampleBall = {
        matchId: 'demo',
        seq: 1,
        innings: 1 as const,
        over: 0,
        ball: 1,
        battingTeam: 'Coastal Strikers',
        bowlingTeam: 'Metro Titans',
        batter: 'Dev Arman',
        bowler: 'Neel Mercer',
        runs: 4,
        batterRuns: 4,
        extras: 0,
        extraType: 'none' as const,
        isLegal: true,
        isWicket: false,
        wicketType: 'none' as const,
        commentaryInput: 'FOUR! Driven through extra cover.',
        timestamp: new Date().toISOString(),
        simulationCycle: 1,
      };
      hubA.publishBall(sampleBall);

      await Promise.all([
        clientA.waitForEvent((e) => e.type === 'ball' && e.seq === 1),
        clientAliceB.waitForEvent((e) => e.type === 'ball' && e.seq === 1),
        clientBobB.waitForEvent((e) => e.type === 'ball' && e.seq === 1),
      ]);

      // Match event on Hub A -> received on Hub B
      hubA.publishMatchEvent('demo', {
        type: 'commentary:generated',
        matchId: 'demo',
        seq: 1,
        commentary: 'Crisp boundary off the front foot.',
        source: 'fallback',
      });
      await clientAliceB.waitForEvent((e) => e.type === 'commentary:generated' && e.seq === 1);

      // Private user event on Hub A targeting Alice -> received ONLY by Alice on Hub B, NOT Bob
      hubA.publishUserEvent(alice.id, {
        type: 'chat:blocked',
        matchId: 'demo',
        reason: 'Policy check',
      });
      await clientAliceB.waitForEvent((e) => e.type === 'chat:blocked');

      // Private room event on Hub A targeting [Alice] -> received ONLY by Alice on Hub B, NOT Bob
      hubA.publishRoomEvent([alice.id], {
        type: 'room:member-joined',
        roomId: 'room-1',
        member: {
          userId: alice.id,
          displayName: 'Alice Fan',
          role: 'member',
          joinedAt: new Date().toISOString(),
        },
        memberCount: 2,
      });
      await clientAliceB.waitForEvent((e) => e.type === 'room:member-joined');

      await new Promise((r) => setTimeout(r, 60));
      expect(clientBobB.events.some((e) => e.type === 'chat:blocked')).toBe(false);
      expect(clientBobB.events.some((e) => e.type === 'room:member-joined')).toBe(false);

      // Duplicate Redis envelope with same eventId must be suppressed (count stays 1)
      const dupEnvelope = JSON.stringify({
        eventId: 'fixed-dup-event-1',
        originInstanceId: hubA.instanceId,
        kind: 'match',
        matchId: 'demo',
        event: {
          type: 'commentary:generated',
          matchId: 'demo',
          seq: 99,
          commentary: 'Delivered exactly once.',
          source: 'fallback',
        },
      });
      hubB.handleRedisEnvelope(dupEnvelope);
      hubB.handleRedisEnvelope(dupEnvelope);
      await clientAliceB.waitForEvent((e) => e.type === 'commentary:generated' && e.seq === 99);
      const count99 = clientAliceB.events.filter(
        (e) => e.type === 'commentary:generated' && e.seq === 99,
      ).length;
      expect(count99).toBe(1);

      // Malformed JSON or invalid envelope is safely ignored
      expect(() => hubB.handleRedisEnvelope('{not-json')).not.toThrow();
      expect(() =>
        hubB.handleRedisEnvelope(JSON.stringify({ kind: 'unknown', bad: true })),
      ).not.toThrow();

      // Hub B receiving envelopes from Redis MUST NOT rebroadcast them back to Redis
      expect(redisBPublishCalls).toBe(0);
    } finally {
      await Promise.all([clientA.close(), clientAliceB.close(), clientBobB.close()]);
      await Promise.all([hubA.close(), hubB.close()]);
      await Promise.all([redisA.shutdown(), redisB.shutdown()]);
      await Promise.all([
        new Promise<void>((r) => serverA.close(() => r())),
        new Promise<void>((r) => serverB.close(() => r())),
      ]);
    }
  });

  it('enforces atomic chat limits under concurrency, shared auth limits across instances, Ask rate limits, and Redis-unavailable fallback', async () => {
    const cluster = new InMemoryRedisCluster();
    const redisA = new RedisService();
    const redisB = new RedisService();
    redisA.setAdapterFactory(() => cluster.createAdapter());
    redisB.setAdapterFactory(() => cluster.createAdapter());
    await Promise.all([redisA.initialize(), redisB.initialize()]);

    // 1) Concurrent chat requests across 2 instances (5 per 10s limit)
    const chatAttempts = await Promise.all(
      Array.from({ length: 8 }, (_, idx) =>
        consumeRateLimit({
          namespace: 'chat',
          key: 'user-123',
          limit: 5,
          windowMs: 10_000,
          redis: idx % 2 === 0 ? redisA : redisB,
        }),
      ),
    );
    expect(chatAttempts.filter((r) => r.allowed)).toHaveLength(5);
    expect(chatAttempts.filter((r) => !r.allowed)).toHaveLength(3);
    expect(chatAttempts.every((r) => r.backend === 'redis')).toBe(true);

    // 2) Auth rate limiter shared across 2 Express instances
    const origFlag = process.env.ENABLE_TEST_RATE_LIMIT;
    process.env.ENABLE_TEST_RATE_LIMIT = 'true';
    try {
      const appA = express();
      const appB = express();
      appA.post('/login', createAuthRateLimiter({ limit: 3, windowMs: 60_000, redis: redisA }), (_req, res) =>
        res.status(200).json({ ok: true }),
      );
      appB.post('/login', createAuthRateLimiter({ limit: 3, windowMs: 60_000, redis: redisB }), (_req, res) =>
        res.status(200).json({ ok: true }),
      );

      expect((await request(appA).post('/login')).status).toBe(200);
      expect((await request(appB).post('/login')).status).toBe(200);
      expect((await request(appA).post('/login')).status).toBe(200);
      const blocked = await request(appB).post('/login');
      expect(blocked.status).toBe(429);

      // 3) Redis unavailable does NOT allow unlimited traffic -> falls back to per-process limiter
      cluster.setDown(true);
      clearLocalRateLimiters();
      const fallbackAllowed1 = await consumeRateLimit({
        namespace: 'ask',
        key: 'user-ask-fallback',
        limit: 2,
        windowMs: 10_000,
        redis: redisA,
      });
      const fallbackAllowed2 = await consumeRateLimit({
        namespace: 'ask',
        key: 'user-ask-fallback',
        limit: 2,
        windowMs: 10_000,
        redis: redisA,
      });
      const fallbackBlocked = await consumeRateLimit({
        namespace: 'ask',
        key: 'user-ask-fallback',
        limit: 2,
        windowMs: 10_000,
        redis: redisA,
      });
      expect(fallbackAllowed1.backend).toBe('memory_fallback');
      expect(fallbackAllowed1.allowed).toBe(true);
      expect(fallbackAllowed2.allowed).toBe(true);
      expect(fallbackBlocked.allowed).toBe(false);

      // 4) Ask Match endpoint rate limit (10/60s) works over fallback/Redis
      const askUser = await signupUser('Ask Rate Fan', 'ask.ratelimit@example.com');
      for (let i = 0; i < 10; i += 1) {
        const okAsk = await request(app)
          .post('/api/matches/demo/ask')
          .set('Authorization', `Bearer ${askUser.token}`)
          .send({ question: 'What is the current score?' });
        expect(okAsk.status).toBe(200);
      }
      const rateLimitedAsk = await request(app)
        .post('/api/matches/demo/ask')
        .set('Authorization', `Bearer ${askUser.token}`)
        .send({ question: 'What is the current score?' });
      expect(rateLimitedAsk.status).toBe(429);
    } finally {
      if (origFlag === undefined) delete process.env.ENABLE_TEST_RATE_LIMIT;
      else process.env.ENABLE_TEST_RATE_LIMIT = origFlag;
      await Promise.all([redisA.shutdown(), redisB.shutdown()]);
    }
  });

  it('coordinates global AI concurrency, pacing, and shared circuit breaker across instances via Redis', async () => {
    const cluster = new InMemoryRedisCluster();
    const redisA = new RedisService();
    const redisB = new RedisService();
    redisA.setAdapterFactory(() => cluster.createAdapter());
    redisB.setAdapterFactory(() => cluster.createAdapter());
    await Promise.all([redisA.initialize(), redisB.initialize()]);

    const mgrA = new GroqRequestManager({
      redis: redisA,
      globalConcurrency: 1,
      minIntervalMs: 35,
      circuitThreshold: 1,
      circuitCooldownMs: 180,
    });
    const mgrB = new GroqRequestManager({
      redis: redisB,
      globalConcurrency: 1,
      minIntervalMs: 35,
      circuitThreshold: 1,
      circuitCooldownMs: 180,
    });

    try {
      let activeTotal = 0;
      let maxObservedTotal = 0;

      const work = async (label: string) => {
        activeTotal += 1;
        maxObservedTotal = Math.max(maxObservedTotal, activeTotal);
        await new Promise((r) => setTimeout(r, 25));
        activeTotal -= 1;
        return label;
      };

      const results = await Promise.all([
        mgrA.schedule('ask', () => work('A1')),
        mgrB.schedule('ask', () => work('B1')),
        mgrA.schedule('moderation', () => work('A2')),
      ]);
      expect(results.sort()).toEqual(['A1', 'A2', 'B1']);
      expect(maxObservedTotal).toBe(1);
      expect(mgrA.getMetricsSnapshot().distributedCoordination).toBe('redis_shared');

      // Manager A trips shared circuit breaker on 429 -> Manager B immediately sees circuit_open
      mgrA.recordRateLimit('ask', 20, {
        limitType: 'tpm',
        retryAfterMs: 150,
      });

      await new Promise((r) => setTimeout(r, 10));
      let mgrBExecuted = false;
      await expect(
        mgrB.schedule('commentary', async () => {
          mgrBExecuted = true;
          return 'should-not-run';
        }),
      ).rejects.toMatchObject({ reason: 'circuit_open' });
      expect(mgrBExecuted).toBe(false);
    } finally {
      mgrA.reset();
      mgrB.reset();
      await Promise.all([redisA.shutdown(), redisB.shutdown()]);
    }
  });

  it('acquires, renews, expires, and owner-safely releases simulator leases', async () => {
    const cluster = new InMemoryRedisCluster();
    const redisA = new RedisService();
    const redisB = new RedisService();
    redisA.setAdapterFactory(() => cluster.createAdapter());
    redisB.setAdapterFactory(() => cluster.createAdapter());
    await Promise.all([redisA.initialize(), redisB.initialize()]);

    const leaseA = new SimulatorLeaseManager({ ownerId: 'instance-A', redis: redisA });
    const leaseB = new SimulatorLeaseManager({ ownerId: 'instance-B', redis: redisB });

    try {
      expect(await leaseA.acquire('demo', 1000)).toBe(true);
      expect(await leaseB.acquire('demo', 1000)).toBe(false);

      // Non-owner cannot renew or release A's lease
      expect(await leaseB.renew('demo', 2000)).toBe(false);
      expect(await leaseB.release('demo')).toBe(false);
      expect((await leaseA.inspect('demo')).ownerId).toBe('instance-A');

      // Owner can renew cleanly
      expect(await leaseA.renew('demo', 1500)).toBe(true);

      // Expiry after TTL lets instance B acquire safely
      cluster.advanceTime(1600);
      expect((await leaseB.inspect('demo')).ownerId).toBeNull();
      expect(await leaseB.acquire('demo', 1000)).toBe(true);

      // A cannot release B's lease; B can release its own
      expect(await leaseA.release('demo')).toBe(false);
      expect((await leaseB.inspect('demo')).ownerId).toBe('instance-B');
      expect(await leaseB.release('demo')).toBe(true);
      expect((await leaseB.inspect('demo')).ownerId).toBeNull();
    } finally {
      await Promise.all([redisA.shutdown(), redisB.shutdown()]);
    }
  });
});
