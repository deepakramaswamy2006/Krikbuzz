import http from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { WebSocket } from 'ws';
import { wsServerEventSchema, type WsServerEvent } from '@krikbuzz/shared';
import { app } from '../src/app.js';
import { calculateOverRuns, scorePrediction } from '../src/engine/predictionScoring.js';
import { AiOverPredictionModel } from '../src/models/AiOverPrediction.js';
import { BallModel } from '../src/models/Ball.js';
import { PredictionModel } from '../src/models/Prediction.js';
import { UserMatchStatsModel } from '../src/models/UserMatchStats.js';
import { ensureAiOverPrediction } from '../src/services/aiPrediction.js';
import { ensureDemoMatch, runDemoSimulationStep } from '../src/services/matchSimulator.js';
import { settleOverPredictions } from '../src/services/predictions.js';
import { matchHub } from '../src/ws/matchHub.js';
import {
  clearTestDatabase,
  startTestDatabase,
  stopTestDatabase,
} from './helpers/testDb.js';

async function signupFan(name: string, email: string): Promise<{ token: string; id: string }> {
  const res = await request(app).post('/api/auth/signup').send({
    name,
    email,
    password: 'secure-password-123',
  });
  expect(res.status).toBe(201);
  return { token: res.body.token as string, id: res.body.user.id as string };
}

describe('Phase 5 Predictions, Scoring Engine, Crowd Privacy, AI & Leaderboard', () => {
  beforeAll(async () => {
    await startTestDatabase();
  }, 60_000);

  beforeEach(async () => {
    await clearTestDatabase();
  });

  afterAll(async () => {
    await stopTestDatabase();
  });

  describe('Prediction scoring rules and extras calculation', () => {
    it('awards 10 for exact, 3 for adjacent, and 0 for non-adjacent buckets', () => {
      expect(scorePrediction('0-5', 0)).toEqual({ actualBucket: '0-5', pointsAwarded: 10, isExact: true });
      expect(scorePrediction('0-5', 5)).toEqual({ actualBucket: '0-5', pointsAwarded: 10, isExact: true });
      expect(scorePrediction('6-10', 6)).toEqual({ actualBucket: '6-10', pointsAwarded: 10, isExact: true });
      expect(scorePrediction('6-10', 10)).toEqual({ actualBucket: '6-10', pointsAwarded: 10, isExact: true });
      expect(scorePrediction('11+', 11)).toEqual({ actualBucket: '11+', pointsAwarded: 10, isExact: true });

      expect(scorePrediction('0-5', 8)).toEqual({ actualBucket: '6-10', pointsAwarded: 3, isExact: false });
      expect(scorePrediction('6-10', 3)).toEqual({ actualBucket: '0-5', pointsAwarded: 3, isExact: false });
      expect(scorePrediction('6-10', 14)).toEqual({ actualBucket: '11+', pointsAwarded: 3, isExact: false });
      expect(scorePrediction('11+', 7)).toEqual({ actualBucket: '6-10', pointsAwarded: 3, isExact: false });

      expect(scorePrediction('0-5', 12)).toEqual({ actualBucket: '11+', pointsAwarded: 0, isExact: false });
      expect(scorePrediction('11+', 4)).toEqual({ actualBucket: '0-5', pointsAwarded: 0, isExact: false });
    });

    it('includes batter runs, wides, no-balls, byes, and leg-byes in over run totals', () => {
      const overRuns = calculateOverRuns([
        { runs: 4, batterRuns: 4, extras: 0 }, // 4
        { runs: 1, batterRuns: 0, extras: 1 }, // wide (1)
        { runs: 5, batterRuns: 4, extras: 1 }, // no-ball + 4 (5)
        { runs: 2, batterRuns: 0, extras: 2 }, // 2 byes
        { runs: 1, batterRuns: 0, extras: 1 }, // 1 leg-bye
        { runs: 0, batterRuns: 0, extras: 0 }, // dot
      ]);
      expect(overRuns).toBe(13);
      expect(scorePrediction('11+', overRuns).pointsAwarded).toBe(10);
    });
  });

  describe('Prediction API validation, locking and crowd privacy', () => {
    it('allows authenticated submission, rejects unauthenticated, invalid buckets, duplicates and late calls', async () => {
      await ensureDemoMatch(20);
      const fan = await signupFan('Alpha Fan', 'alpha@example.com');

      // Unauthenticated rejected with 401
      const unauth = await request(app)
        .post('/api/matches/demo/predictions')
        .send({ innings: 1, over: 0, bucket: '6-10' });
      expect(unauth.status).toBe(401);

      // Invalid bucket rejected with 400
      const invalidBucket = await request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${fan.token}`)
        .send({ innings: 1, over: 0, bucket: '15+' });
      expect(invalidBucket.status).toBe(400);

      // Valid submission for Over 0 (before first delivery)
      const valid = await request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${fan.token}`)
        .send({ innings: 1, over: 0, bucket: '6-10' });
      expect(valid.status).toBe(201);
      expect(valid.body.prediction.status).toBe('OPEN');
      expect(valid.body.prediction.bucket).toBe('6-10');

      // Duplicate submission rejected with 409
      const duplicate = await request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${fan.token}`)
        .send({ innings: 1, over: 0, bucket: '0-5' });
      expect(duplicate.status).toBe(409);

      // Crowd distribution and AI call must stay hidden before Over 0 locks
      const crowdBeforeLock = await request(app).get(
        '/api/matches/demo/predictions/crowd?innings=1&over=0',
      );
      expect(crowdBeforeLock.status).toBe(200);
      expect(crowdBeforeLock.body.locked).toBe(false);
      expect(crowdBeforeLock.body.totalPredictions).toBe(1);
      expect(crowdBeforeLock.body.buckets).toBeNull();
      expect(crowdBeforeLock.body.percentages).toBeNull();
      expect(crowdBeforeLock.body.aiPrediction).toBeNull();

      // Simulator persists the first ball of Over 0 -> locks OPEN predictions and reveals crowd/AI
      await runDemoSimulationStep(20);

      const myAfterFirstBall = await request(app)
        .get('/api/matches/demo/predictions/me')
        .set('Authorization', `Bearer ${fan.token}`);
      expect(myAfterFirstBall.status).toBe(200);
      expect(myAfterFirstBall.body.predictions[0].status).toBe('LOCKED');
      expect(myAfterFirstBall.body.predictions[0].lockedAt).toBeTruthy();

      // Late submission for Over 0 rejected with 409
      const fanLate = await signupFan('Late Fan', 'late@example.com');
      const lateRes = await request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${fanLate.token}`)
        .send({ innings: 1, over: 0, bucket: '0-5' });
      expect(lateRes.status).toBe(409);

      // Crowd distribution and AI prediction are now revealed
      const crowdAfterLock = await request(app).get(
        '/api/matches/demo/predictions/crowd?innings=1&over=0',
      );
      expect(crowdAfterLock.status).toBe(200);
      expect(crowdAfterLock.body.locked).toBe(true);
      expect(crowdAfterLock.body.buckets).toEqual({ '0-5': 0, '6-10': 1, '11+': 0 });
      expect(crowdAfterLock.body.percentages).toEqual({ '0-5': 0, '6-10': 100, '11+': 0 });
      expect(crowdAfterLock.body.aiPrediction?.bucket).toBeTruthy();
      expect(crowdAfterLock.body.aiPrediction?.reasoning).toBeTruthy();
    });
  });

  describe('Over settlement, idempotency, restart safety, leaderboard and WebSocket events', () => {
    it('settles over predictions idempotently, keeps XP separate, ranks leaderboard with pagination, and emits WS events', async () => {
      await ensureDemoMatch(20);

      const fan1 = await signupFan('Top Predictor', 'top@example.com');
      const fan2 = await signupFan('Mid Predictor', 'mid@example.com');
      const fan3 = await signupFan('Miss Predictor', 'miss@example.com');

      const server = http.createServer(app);
      matchHub.attach(server);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('Expected port');

      const wsEvents: WsServerEvent[] = [];
      const ws = new WebSocket(`ws://127.0.0.1:${addr.port}/ws?matchId=demo&since=0`);
      await new Promise<void>((resolve) => ws.once('open', () => resolve()));
      ws.on('message', (data) => {
        wsEvents.push(wsServerEventSchema.parse(JSON.parse(String(data))));
      });

      try {
        await request(app)
          .post('/api/matches/demo/predictions')
          .set('Authorization', `Bearer ${fan1.token}`)
          .send({ innings: 1, over: 0, bucket: '0-5' });
        await request(app)
          .post('/api/matches/demo/predictions')
          .set('Authorization', `Bearer ${fan2.token}`)
          .send({ innings: 1, over: 0, bucket: '6-10' });
        await request(app)
          .post('/api/matches/demo/predictions')
          .set('Authorization', `Bearer ${fan3.token}`)
          .send({ innings: 1, over: 0, bucket: '11+' });

        let matchState = await ensureDemoMatch(20);
        let guard = 0;
        while (matchState.legalBalls < 6 && guard < 15) {
          matchState = await runDemoSimulationStep(20, {
            onBallPersisted: (ball) => matchHub.publishBall(ball),
            onMatchEvent: (ev) => matchHub.publishMatchEvent('demo', ev),
          });
          guard += 1;
        }
        expect(matchState.legalBalls).toBe(6);

        await new Promise((resolve) => setTimeout(resolve, 60));

        const eventTypes = wsEvents.map((e) => e.type);
        expect(eventTypes).toContain('ball');
        expect(eventTypes).toContain('prediction:locked');
        expect(eventTypes).toContain('crowd:updated');
        expect(eventTypes).toContain('prediction:settled');
        expect(eventTypes).toContain('leaderboard:updated');

        const over0Balls = await BallModel.find({
          matchId: 'demo',
          simulationCycle: 1,
          innings: 1,
          over: 0,
        }).lean();
        const actualOver0Runs = calculateOverRuns(over0Balls);

        const settledDocs = await PredictionModel.find({
          matchId: 'demo',
          simulationCycle: 1,
          innings: 1,
          over: 0,
        }).lean();
        expect(settledDocs.every((p) => p.status === 'SETTLED')).toBe(true);
        expect(settledDocs.every((p) => p.actualRuns === actualOver0Runs)).toBe(true);

        const statsBeforeDuplicateSettle = await UserMatchStatsModel.find({ matchId: 'demo' })
          .sort({ totalPoints: -1 })
          .lean();

        const duplicateAttempt = await settleOverPredictions({
          match: matchState,
          innings: 1,
          over: 0,
        });
        expect(duplicateAttempt.settledNow).toBe(false);
        expect(duplicateAttempt.settledCount).toBe(0);

        await ensureDemoMatch(20);
        await runDemoSimulationStep(20);

        const statsAfterRestart = await UserMatchStatsModel.find({ matchId: 'demo' })
          .sort({ totalPoints: -1 })
          .lean();
        expect(statsAfterRestart.map((s) => s.totalPoints)).toEqual(
          statsBeforeDuplicateSettle.map((s) => s.totalPoints),
        );

        const page1 = await request(app)
          .get('/api/matches/demo/leaderboard?page=1&limit=2')
          .set('Authorization', `Bearer ${fan3.token}`);
        expect(page1.status).toBe(200);
        expect(page1.body.totalUsers).toBe(3);
        expect(page1.body.entries).toHaveLength(2);
        expect(page1.body.entries[0].rank).toBe(1);
        expect(page1.body.entries[1].rank).toBe(2);
        expect(page1.body.entries[0].totalPoints).toBeGreaterThanOrEqual(
          page1.body.entries[1].totalPoints,
        );
        expect(page1.body.entries[0].email).toBeUndefined();
        expect(page1.body.entries[0].passwordHash).toBeUndefined();
        expect(page1.body.currentUserEntry?.userId).toBe(fan3.id);

        const page2 = await request(app)
          .get('/api/matches/demo/leaderboard?page=2&limit=2');
        expect(page2.status).toBe(200);
        expect(page2.body.entries).toHaveLength(1);
        expect(page2.body.entries[0].rank).toBe(3);

        const aiOver1 = await AiOverPredictionModel.findOne({
          matchId: 'demo',
          simulationCycle: 1,
          innings: 1,
          over: 1,
        }).lean();
        expect(aiOver1).not.toBeNull();

        const aiSame = await ensureAiOverPrediction({
          matchId: 'demo',
          simulationCycle: 1,
          innings: 1,
          over: 1,
          maxOvers: 20,
          currentWickets: 0,
        });
        expect(aiSame.bucket).toBe(aiOver1!.bucket);
      } finally {
        ws.close();
        await matchHub.close();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
  });
});
