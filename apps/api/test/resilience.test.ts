import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { app } from '../src/app.js';
import {
  computeBackoffDelayMs,
  configureReconnectPolicy,
  connectDatabase,
  disconnectDatabase,
  getDatabaseStatus,
  isDatabaseConnected,
} from '../src/db/connection.js';
import { BallModel } from '../src/models/Ball.js';
import { MatchModel } from '../src/models/Match.js';
import { UserModel } from '../src/models/User.js';
import { ensureDemoMatch, matchSimulator } from '../src/services/matchSimulator.js';

describe('Database outage, reconnection and simulator resilience', () => {
  let memoryServer: MongoMemoryServer;
  let previousMongoUri: string | undefined;

  beforeAll(async () => {
    previousMongoUri = process.env.MONGODB_URI;
    memoryServer = await MongoMemoryServer.create({
      instance: { dbName: 'krikbuzz_resilience_test' },
    });
    process.env.MONGODB_URI = memoryServer.getUri();
    process.env.JWT_SECRET =
      process.env.JWT_SECRET || 'test-only-jwt-secret-at-least-32-chars-long';
    configureReconnectPolicy({ baseDelayMs: 120, maxDelayMs: 300, maxAttempts: 5 });

    await connectDatabase();
    await Promise.all([
      UserModel.syncIndexes(),
      MatchModel.syncIndexes(),
      BallModel.syncIndexes(),
    ]);
  }, 60_000);

  beforeEach(async () => {
    await matchSimulator.stop();
    if (!isDatabaseConnected()) {
      await disconnectDatabase();
      await connectDatabase();
    }
    await Promise.all([
      MatchModel.deleteMany({}),
      BallModel.deleteMany({}),
    ]);
  });

  afterAll(async () => {
    await matchSimulator.stop();
    await disconnectDatabase();
    configureReconnectPolicy({ baseDelayMs: 1000, maxDelayMs: 30_000, maxAttempts: 10 });
    if (previousMongoUri === undefined) {
      delete process.env.MONGODB_URI;
    } else {
      process.env.MONGODB_URI = previousMongoUri;
    }
    await memoryServer.stop();
  });

  it('computes bounded exponential backoff with jitter', () => {
    for (let i = 0; i < 20; i++) {
      const attempt1 = computeBackoffDelayMs(1, 1000, 30_000);
      const attempt3 = computeBackoffDelayMs(3, 1000, 30_000);
      const attempt10 = computeBackoffDelayMs(10, 1000, 30_000);

      expect(attempt1).toBeGreaterThanOrEqual(800);
      expect(attempt1).toBeLessThanOrEqual(1200);
      expect(attempt3).toBeGreaterThanOrEqual(3200);
      expect(attempt3).toBeLessThanOrEqual(4800);
      expect(attempt10).toBeLessThanOrEqual(36_000);
    }
  });

  it('tracks readiness state transitions across disconnection and reconnection while keeping /api/health alive', async () => {
    await ensureDemoMatch(20);

    expect((await request(app).get('/api/health')).status).toBe(200);
    expect((await request(app).get('/api/ready')).status).toBe(200);
    expect((await request(app).get('/api/matches/demo')).status).toBe(200);

    // Simulate outage
    await disconnectDatabase();
    expect(isDatabaseConnected()).toBe(false);
    expect(getDatabaseStatus().state).toBe('disconnected');

    const healthDuringOutage = await request(app).get('/api/health');
    expect(healthDuringOutage.status).toBe(200);
    expect(healthDuringOutage.body).toEqual({ status: 'ok' });

    const readyDuringOutage = await request(app).get('/api/ready');
    expect(readyDuringOutage.status).toBe(503);
    expect(readyDuringOutage.body).toEqual({
      database: 'unavailable',
      redis: 'disabled',
      redisLatencyMs: null,
      pubsub: 'disabled',
    });

    const matchDuringOutage = await request(app).get('/api/matches/demo');
    expect(matchDuringOutage.status).toBe(503);
    expect(matchDuringOutage.body).toEqual({ error: 'Database unavailable' });

    // Reconnect and verify readiness recovers
    await connectDatabase();
    expect(isDatabaseConnected()).toBe(true);
    expect(getDatabaseStatus().state).toBe('connected');

    expect((await request(app).get('/api/ready')).status).toBe(200);
    expect((await request(app).get('/api/matches/demo')).status).toBe(200);
  });

  it('pauses simulator during a database outage, reconnects automatically, and resumes without duplicate or reset sequences', async () => {
    await matchSimulator.start(50);
    await matchSimulator.tick();
    await matchSimulator.tick();

    const beforeOutage = await MatchModel.findOne({ matchId: 'demo' }).lean();
    expect(beforeOutage?.lastSeq).toBeGreaterThanOrEqual(2);
    const seqBeforeOutage = beforeOutage!.lastSeq;

    // Trigger an unexpected connection drop via underlying client close
    await mongoose.connection.getClient().close(true);

    // Tick detects transient failure immediately, pauses simulator, and schedules reconnect
    await matchSimulator.tick();
    expect(matchSimulator.getState()).toBe('paused_db_outage');
    expect((await request(app).get('/api/ready')).status).toBe(503);
    expect((await request(app).get('/api/matches/demo')).status).toBe(503);

    // Wait for bounded auto-reconnection to re-establish connection
    let reconnected = false;
    for (let i = 0; i < 40; i++) {
      if (isDatabaseConnected() && matchSimulator.getState() === 'running') {
        reconnected = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(reconnected).toBe(true);
    expect((await request(app).get('/api/ready')).status).toBe(200);

    // Advance simulator after recovery — no duplicate seq or lost deliveries
    await matchSimulator.tick();
    await matchSimulator.stop();

    const afterRecovery = await MatchModel.findOne({ matchId: 'demo' }).lean();
    expect(afterRecovery?.lastSeq).toBeGreaterThan(seqBeforeOutage);

    const balls = await BallModel.find({ matchId: 'demo' }).sort({ seq: 1 }).lean();
    expect(balls.length).toBe(afterRecovery!.lastSeq);
    expect(balls.every((b, index) => b.seq === index + 1)).toBe(true);
  }, 15_000);

  it('preserves existing sequence numbers across full server/simulator restart', async () => {
    await matchSimulator.start(60);
    await matchSimulator.tick();
    await matchSimulator.tick();
    await matchSimulator.stop();
    await disconnectDatabase();

    await connectDatabase();
    const resumedMatch = await ensureDemoMatch(20);
    const seqAtRestart = resumedMatch.lastSeq;
    expect(seqAtRestart).toBeGreaterThanOrEqual(2);

    await matchSimulator.start(60);
    await matchSimulator.tick();
    await matchSimulator.stop();

    const finalMatch = await MatchModel.findOne({ matchId: 'demo' }).lean();
    expect(finalMatch?.lastSeq).toBeGreaterThan(seqAtRestart);

    const balls = await BallModel.find({ matchId: 'demo' }).sort({ seq: 1 }).lean();
    expect(balls.every((b, idx) => b.seq === idx + 1)).toBe(true);
  });
});
