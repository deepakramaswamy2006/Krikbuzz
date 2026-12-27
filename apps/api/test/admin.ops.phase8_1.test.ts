import http from 'node:http';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import { WebSocket } from 'ws';
import { wsServerEventSchema, type WsServerEvent } from '@krikbuzz/shared';
import { app } from '../src/app.js';
import {
  connectDatabase,
  disconnectDatabase,
  isDatabaseConnected,
} from '../src/db/connection.js';
import { seedAdmin } from '../src/db/seedAdmin.js';
import { BallModel } from '../src/models/Ball.js';
import { MatchModel } from '../src/models/Match.js';
import {
  ensureDemoMatch,
  matchSimulator,
} from '../src/services/matchSimulator.js';
import { matchHub } from '../src/ws/matchHub.js';
import {
  clearTestDatabase,
  startTestDatabase,
  stopTestDatabase,
} from './helpers/testDb.js';

async function signupFan(name: string, email: string): Promise<string> {
  const res = await request(app).post('/api/auth/signup').send({
    name,
    email,
    password: 'secure-password-123',
  });
  expect(res.status).toBe(201);
  return res.body.token as string;
}

async function createAndLoginAdmin(): Promise<string> {
  await seedAdmin({
    email: 'ops.admin@example.com',
    password: 'AdminPassword1234!',
    name: 'Ops Admin',
  });
  const loginRes = await request(app).post('/api/auth/login').send({
    email: 'ops.admin@example.com',
    password: 'AdminPassword1234!',
  });
  expect(loginRes.status).toBe(200);
  expect(loginRes.body.user.role).toBe('admin');
  return loginRes.body.token as string;
}

describe('Phase 8.1 Admin Simulation Controls & Match Operations', () => {
  beforeAll(async () => {
    await startTestDatabase();
  }, 60_000);

  beforeEach(async () => {
    await matchSimulator.stop();
    await clearTestDatabase();
    await ensureDemoMatch();
  });

  afterEach(async () => {
    await matchSimulator.stop();
  });

  afterAll(async () => {
    await stopTestDatabase();
  });

  it('rejects unauthenticated requests (401) and non-admin fans (403) across all admin simulation endpoints', async () => {
    const fanToken = await signupFan('Regular Fan', 'regular.fan@example.com');

    const endpoints: Array<{ method: 'get' | 'post'; path: string }> = [
      { method: 'get', path: '/api/admin/matches/demo/status' },
      { method: 'post', path: '/api/admin/matches/demo/start' },
      { method: 'post', path: '/api/admin/matches/demo/pause' },
      { method: 'post', path: '/api/admin/matches/demo/resume' },
      { method: 'post', path: '/api/matches/demo/simulate' },
    ];

    for (const ep of endpoints) {
      const unauthRes =
        ep.method === 'get'
          ? await request(app).get(ep.path)
          : await request(app).post(ep.path);
      expect(unauthRes.status).toBe(401);

      const fanRes =
        ep.method === 'get'
          ? await request(app).get(ep.path).set('Authorization', `Bearer ${fanToken}`)
          : await request(app).post(ep.path).set('Authorization', `Bearer ${fanToken}`);
      expect(fanRes.status).toBe(403);
    }

    // Even invalid client role claims in signup body cannot escalate privileges
    const escalatedSignup = await request(app).post('/api/auth/signup').send({
      name: 'Sneaky Fan',
      email: 'sneaky@example.com',
      password: 'secure-password-123',
      role: 'admin',
    });
    expect(escalatedSignup.status).toBe(201);
    expect(escalatedSignup.body.user.role).toBe('fan');

    const sneakyStatus = await request(app)
      .get('/api/admin/matches/demo/status')
      .set('Authorization', `Bearer ${escalatedSignup.body.token as string}`);
    expect(sneakyStatus.status).toBe(403);
  });

  it('enforces STOPPED -> RUNNING -> PAUSED -> RUNNING lifecycle, duplicate-start rejection, idempotent pause/resume, and validation', async () => {
    const adminToken = await createAndLoginAdmin();

    // Initial STOPPED status
    const initialStatus = await request(app)
      .get('/api/admin/matches/demo/status')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(initialStatus.status).toBe(200);
    expect(initialStatus.body.matchId).toBe('demo');
    expect(initialStatus.body.simulatorState).toBe('STOPPED');
    expect(initialStatus.body.mongoConnected).toBe(true);

    // Invalid match ID and unknown match validation
    const invalidId = await request(app)
      .get('/api/admin/matches/invalid id!/status')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(invalidId.status).toBe(400);

    const unknownMatch = await request(app)
      .post('/api/admin/matches/nonexistent-match/start')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(unknownMatch.status).toBe(404);

    // Resume from STOPPED is rejected cleanly (409)
    const resumeStopped = await request(app)
      .post('/api/admin/matches/demo/resume')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(resumeStopped.status).toBe(409);

    // Pause while STOPPED is safely idempotent (changed: false)
    const pauseStopped = await request(app)
      .post('/api/admin/matches/demo/pause')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(pauseStopped.status).toBe(200);
    expect(pauseStopped.body.changed).toBe(false);
    expect(pauseStopped.body.status.simulatorState).toBe('STOPPED');

    // Start -> RUNNING
    const startRes = await request(app)
      .post('/api/admin/matches/demo/start')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(startRes.status).toBe(200);
    expect(startRes.body.action).toBe('start');
    expect(startRes.body.changed).toBe(true);
    expect(startRes.body.status.simulatorState).toBe('RUNNING');
    expect(matchSimulator.isRunning()).toBe(true);

    // Duplicate start -> 409 Conflict (no duplicate timer)
    const dupStart = await request(app)
      .post('/api/admin/matches/demo/start')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(dupStart.status).toBe(409);

    // Pause -> PAUSED
    const pauseRes = await request(app)
      .post('/api/admin/matches/demo/pause')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(pauseRes.status).toBe(200);
    expect(pauseRes.body.action).toBe('pause');
    expect(pauseRes.body.changed).toBe(true);
    expect(pauseRes.body.status.simulatorState).toBe('PAUSED');
    expect(matchSimulator.isRunning()).toBe(false);

    // Duplicate pause -> idempotent 200 (changed: false)
    const dupPause = await request(app)
      .post('/api/admin/matches/demo/pause')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(dupPause.status).toBe(200);
    expect(dupPause.body.changed).toBe(false);
    expect(dupPause.body.status.simulatorState).toBe('PAUSED');

    // Resume -> RUNNING without resetting sequence/score
    const resumeRes = await request(app)
      .post('/api/admin/matches/demo/resume')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(resumeRes.status).toBe(200);
    expect(resumeRes.body.action).toBe('resume');
    expect(resumeRes.body.changed).toBe(true);
    expect(resumeRes.body.status.simulatorState).toBe('RUNNING');

    // Duplicate resume -> idempotent 200 (changed: false)
    const dupResume = await request(app)
      .post('/api/admin/matches/demo/resume')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(dupResume.status).toBe(200);
    expect(dupResume.body.changed).toBe(false);
  });

  it('triggers single persisted simulation step, prevents concurrent simulation steps, broadcasts via WS, and preserves sequence continuity', async () => {
    const adminToken = await createAndLoginAdmin();

    const server = http.createServer(app);
    matchHub.attach(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Expected TCP port');

    const unsubBall = matchSimulator.onBallPersisted((ball) => {
      matchHub.publishBall(ball);
    });
    const unsubEvent = matchSimulator.onMatchEvent((event) => {
      matchHub.publishMatchEvent(
        event.type === 'crowd:updated' ? event.crowd.matchId : event.matchId,
        event,
      );
    });

    const ws = new WebSocket(`ws://127.0.0.1:${addr.port}/ws?matchId=demo&since=0`);
    const wsEvents: WsServerEvent[] = [];
    ws.on('message', (data) => {
      wsEvents.push(wsServerEventSchema.parse(JSON.parse(String(data))));
    });

    try {
      await new Promise<void>((resolve, reject) => {
        ws.once('open', () => resolve());
        ws.once('error', reject);
      });

      // Step 1 & Step 2 while STOPPED preserve monotonic seq 1 -> 2
      const step1 = await request(app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(step1.status).toBe(200);
      expect(step1.body.simulated).toBe(true);
      expect(step1.body.ball.seq).toBe(1);
      expect(step1.body.match.lastSeq).toBe(1);

      const step2 = await request(app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(step2.status).toBe(200);
      expect(step2.body.ball.seq).toBe(2);
      expect(step2.body.match.lastSeq).toBe(2);

      // Concurrent simulate requests: one wins (200), concurrent caller gets 409
      const [concurrentA, concurrentB] = await Promise.all([
        request(app)
          .post('/api/matches/demo/simulate')
          .set('Authorization', `Bearer ${adminToken}`),
        request(app)
          .post('/api/matches/demo/simulate')
          .set('Authorization', `Bearer ${adminToken}`),
      ]);
      const statuses = [concurrentA.status, concurrentB.status].sort();
      expect(statuses).toEqual([200, 409]);

      // Start, pause, resume, then step again — sequence continues monotonically without reset
      await request(app)
        .post('/api/admin/matches/demo/start')
        .set('Authorization', `Bearer ${adminToken}`);
      await request(app)
        .post('/api/admin/matches/demo/pause')
        .set('Authorization', `Bearer ${adminToken}`);

      const step4 = await request(app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(step4.status).toBe(200);
      expect(step4.body.ball.seq).toBeGreaterThanOrEqual(4);

      const storedBalls = await BallModel.find({ matchId: 'demo' }).sort({ seq: 1 }).lean();
      expect(storedBalls.length).toBe(step4.body.match.lastSeq);
      expect(storedBalls.every((b, idx) => b.seq === idx + 1)).toBe(true);

      await new Promise((r) => setTimeout(r, 100));
      const wsBallSeqs = wsEvents
        .filter((e): e is Extract<WsServerEvent, { type: 'ball' }> => e.type === 'ball')
        .map((e) => e.seq);
      expect(wsBallSeqs).toContain(1);
      expect(wsBallSeqs).toContain(2);
      expect(wsBallSeqs).toContain(step4.body.ball.seq);

      const statusRes = await request(app)
        .get('/api/admin/matches/demo/status')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(statusRes.status).toBe(200);
      expect(statusRes.body.wsSubscribers).toBe(1);
      expect(statusRes.body.recentEvents.length).toBeGreaterThan(0);
    } finally {
      unsubBall();
      unsubEvent();
      ws.close();
      await matchHub.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('rejects admin simulation safely with 503 during MongoDB disconnection and preserves sequence on reconnect', async () => {
    const adminToken = await createAndLoginAdmin();

    const step1 = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(step1.status).toBe(200);
    const seqBeforeDrop = step1.body.match.lastSeq as number;

    await matchSimulator.start(50);

    // Simulate MongoDB outage
    await mongoose.connection.getClient().close(true);
    await matchSimulator.tick();
    expect(matchSimulator.getState()).toBe('paused_db_outage');

    const simDuringOutage = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(simDuringOutage.status).toBe(503);

    const statusDuringOutage = await request(app)
      .get('/api/admin/matches/demo/status')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(statusDuringOutage.status).toBe(503);

    // Wait for automatic reconnection
    for (let i = 0; i < 40; i++) {
      if (isDatabaseConnected()) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    await matchSimulator.stop();
    if (!isDatabaseConnected()) {
      await disconnectDatabase();
      await connectDatabase();
    }

    const matchAfterReconnect = await MatchModel.findOne({ matchId: 'demo' }).lean();
    expect(matchAfterReconnect?.lastSeq).toBeGreaterThanOrEqual(seqBeforeDrop);
  }, 15_000);
});
