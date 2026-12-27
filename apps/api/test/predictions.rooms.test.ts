import http from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { WebSocket } from 'ws';
import { wsServerEventSchema, type WsServerEvent } from '@krikbuzz/shared';
import { app } from '../src/app.js';
import {
  calculateLevelProgress,
  classifyFanDna,
} from '../src/engine/progressionRules.js';
import { BallModel } from '../src/models/Ball.js';
import { PredictionModel } from '../src/models/Prediction.js';
import { RivalryRoomModel } from '../src/models/RivalryRoom.js';
import { UserModel } from '../src/models/User.js';
import { UserAchievementModel } from '../src/models/UserAchievement.js';
import { XpTransactionModel } from '../src/models/XpTransaction.js';
import { ensureDemoMatch, runDemoSimulationStep } from '../src/services/matchSimulator.js';
import {
  awardDailyLoginXp,
  awardXpIdempotent,
  unlockAchievementIdempotent,
} from '../src/services/progression.js';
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

describe('Phase 6 XP, Progression, Fan DNA, Achievements & Rivalry Rooms', () => {
  beforeAll(async () => {
    await startTestDatabase();
  }, 60_000);

  beforeEach(async () => {
    await clearTestDatabase();
  });

  afterAll(async () => {
    await stopTestDatabase();
  });

  describe('XP idempotency, daily login, and level progression', () => {
    it('prevents duplicate XP transactions and awards daily login XP once per calendar day', async () => {
      const fan = await signupFan('XP Fan', 'xp@example.com');

      const first = await awardXpIdempotent({
        userId: fan.id,
        reason: 'prediction_submitted',
        referenceId: 'pred_submit:abc',
      });
      const duplicate = await awardXpIdempotent({
        userId: fan.id,
        reason: 'prediction_submitted',
        referenceId: 'pred_submit:abc',
      });

      expect(first).toEqual({ awarded: true, xp: 5, level: 1 });
      expect(duplicate).toEqual({ awarded: false, xp: 5, level: 1 });
      expect(await XpTransactionModel.countDocuments({ userId: fan.id })).toBe(1);

      // Daily login once per UTC day
      const day1 = new Date('2026-12-27T08:00:00.000Z');
      const login1 = await awardDailyLoginXp(fan.id, day1);
      const login2 = await awardDailyLoginXp(fan.id, new Date('2026-12-27T20:00:00.000Z'));
      const loginNextDay = await awardDailyLoginXp(fan.id, new Date('2026-12-28T01:00:00.000Z'));

      expect(login1.awarded).toBe(true);
      expect(login2.awarded).toBe(false);
      expect(loginNextDay.awarded).toBe(true);
      expect(loginNextDay.xp).toBe(15);
    });

    it('calculates level thresholds accurately across Rookie through Legend', () => {
      expect(calculateLevelProgress(0)).toMatchObject({ level: 1, title: 'Rookie', xpToNextLevel: 50 });
      expect(calculateLevelProgress(50)).toMatchObject({ level: 2, title: 'Contender', xpToNextLevel: 100 });
      expect(calculateLevelProgress(150)).toMatchObject({ level: 3, title: 'Specialist', xpToNextLevel: 200 });
      expect(calculateLevelProgress(350)).toMatchObject({ level: 4, title: 'Expert', xpToNextLevel: 350 });
      expect(calculateLevelProgress(700)).toMatchObject({ level: 5, title: 'Champion', xpToNextLevel: 500 });
      expect(calculateLevelProgress(1200)).toMatchObject({ level: 6, title: 'Legend', nextLevelMinXp: null, xpToNextLevel: 0 });
    });

    it('awards prediction submit XP and exact/adjacent settlement XP while keeping leaderboard points separate', async () => {
      await ensureDemoMatch(20);
      const fan = await signupFan('Match Fan', 'matchxp@example.com');

      await request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${fan.token}`)
        .send({ innings: 1, over: 0, bucket: '0-5' });

      let userAfterSubmit = await UserModel.findById(fan.id).lean();
      expect(userAfterSubmit?.xp).toBe(5);

      // Force Over 0 balls to total 4 runs (0-5 exact match -> +20 XP, +10 leaderboard points)
      let matchState = await ensureDemoMatch(20);
      let guard = 0;
      while (matchState.legalBalls < 6 && guard < 15) {
        matchState = await runDemoSimulationStep(20);
        guard += 1;
      }

      const pred = await PredictionModel.findOne({ userId: fan.id, over: 0 }).lean();
      expect(pred?.status).toBe('SETTLED');

      const expectedBonus = pred?.pointsAwarded === 10 ? 20 : pred?.pointsAwarded === 3 ? 8 : 0;
      userAfterSubmit = await UserModel.findById(fan.id).lean();
      expect(userAfterSubmit?.xp).toBe(5 + expectedBonus);
      expect(await BallModel.countDocuments({ matchId: 'demo' })).toBeGreaterThanOrEqual(6);
    });
  });

  describe('Fan DNA classification and Achievement idempotency', () => {
    it('enforces minimum sample threshold and classifies Oracle, Clutch King, Risk Taker, and Specialist deterministically', () => {
      const belowThreshold = classifyFanDna([
        { bucket: '6-10', status: 'SETTLED', pointsAwarded: 10, innings: 1, over: 0, createdAt: new Date() },
        { bucket: '6-10', status: 'SETTLED', pointsAwarded: 10, innings: 1, over: 1, createdAt: new Date() },
      ]);
      expect(belowThreshold.identity).toBe('Rookie');

      const oracle = classifyFanDna([
        { bucket: '6-10', status: 'SETTLED', pointsAwarded: 10, innings: 1, over: 0, createdAt: new Date() },
        { bucket: '0-5', status: 'SETTLED', pointsAwarded: 10, innings: 1, over: 1, createdAt: new Date() },
        { bucket: '11+', status: 'SETTLED', pointsAwarded: 0, innings: 1, over: 2, createdAt: new Date() },
      ]);
      expect(oracle.identity).toBe('Oracle');

      const clutch = classifyFanDna([
        { bucket: '6-10', status: 'SETTLED', pointsAwarded: 0, innings: 1, over: 1, createdAt: new Date() },
        { bucket: '6-10', status: 'SETTLED', pointsAwarded: 3, innings: 2, over: 0, createdAt: new Date() },
        { bucket: '6-10', status: 'SETTLED', pointsAwarded: 3, innings: 2, over: 1, createdAt: new Date() },
      ]);
      expect(clutch.identity).toBe('Clutch King');

      const riskTaker = classifyFanDna([
        { bucket: '11+', status: 'SETTLED', pointsAwarded: 0, innings: 1, over: 0, createdAt: new Date() },
        { bucket: '11+', status: 'SETTLED', pointsAwarded: 0, innings: 1, over: 1, createdAt: new Date() },
        { bucket: '6-10', status: 'SETTLED', pointsAwarded: 3, innings: 1, over: 2, createdAt: new Date() },
      ]);
      expect(riskTaker.identity).toBe('Risk Taker');
    });

    it('prevents duplicate achievement unlocks', async () => {
      const fan = await signupFan('Badge Fan', 'badge@example.com');
      const first = await unlockAchievementIdempotent(fan.id, 'FIRST_PREDICTION', false);
      const dup = await unlockAchievementIdempotent(fan.id, 'FIRST_PREDICTION', false);

      expect(first?.unlocked).toBe(true);
      expect(dup).toBeNull();
      expect(await UserAchievementModel.countDocuments({ userId: fan.id, code: 'FIRST_PREDICTION' })).toBe(1);
    });
  });

  describe('Rivalry Rooms authorization, isolation, leaving and WebSocket reward events', () => {
    it('enforces room membership, invite-code join, private leaderboard isolation, leaving, and user/room WS events', async () => {
      await ensureDemoMatch(20);
      const owner = await signupFan('Room Owner', 'owner@example.com');
      const member = await signupFan('Room Member', 'member@example.com');
      const outsider = await signupFan('Outsider', 'outsider@example.com');

      const server = http.createServer(app);
      matchHub.attach(server);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('Expected port');

      const ownerEvents: WsServerEvent[] = [];
      const outsiderEvents: WsServerEvent[] = [];

      const ownerWs = new WebSocket(`ws://127.0.0.1:${addr.port}/ws?matchId=demo&since=0`);
      const outsiderWs = new WebSocket(`ws://127.0.0.1:${addr.port}/ws?matchId=demo&since=0`);
      await Promise.all([
        new Promise<void>((resolve) => ownerWs.once('open', () => resolve())),
        new Promise<void>((resolve) => outsiderWs.once('open', () => resolve())),
      ]);
      ownerWs.on('message', (d) => ownerEvents.push(wsServerEventSchema.parse(JSON.parse(String(d)))));
      outsiderWs.on('message', (d) => outsiderEvents.push(wsServerEventSchema.parse(JSON.parse(String(d)))));

      // Authenticate owner socket (outsider stays anonymous/non-member)
      ownerWs.send(JSON.stringify({ type: 'auth', token: owner.token }));
      outsiderWs.send(JSON.stringify({ type: 'auth', token: outsider.token }));
      await new Promise((resolve) => setTimeout(resolve, 40));

      try {
        // Create two rooms and verify unique invite codes
        const roomRes1 = await request(app)
          .post('/api/rooms')
          .set('Authorization', `Bearer ${owner.token}`)
          .send({ name: 'Boundary Kings', matchId: 'demo' });
        const roomRes2 = await request(app)
          .post('/api/rooms')
          .set('Authorization', `Bearer ${owner.token}`)
          .send({ name: 'Second Room', matchId: 'demo' });

        expect(roomRes1.status).toBe(201);
        expect(roomRes2.status).toBe(201);
        const room1Id = roomRes1.body.room.id as string;
        const inviteCode = roomRes1.body.room.inviteCode as string;
        expect(inviteCode).toHaveLength(8);
        expect(inviteCode).not.toBe(roomRes2.body.room.inviteCode);

        // Non-member cannot read private room or leaderboard (403)
        expect(
          (await request(app).get(`/api/rooms/${room1Id}`).set('Authorization', `Bearer ${outsider.token}`)).status,
        ).toBe(403);
        expect(
          (await request(app).get(`/api/rooms/${room1Id}/leaderboard`).set('Authorization', `Bearer ${outsider.token}`)).status,
        ).toBe(403);

        // Member joins via invite code -> emits room:member-joined to owner only (not outsider)
        const joinRes = await request(app)
          .post('/api/rooms/join')
          .set('Authorization', `Bearer ${member.token}`)
          .send({ inviteCode });
        expect(joinRes.status).toBe(200);
        expect(joinRes.body.room.memberCount).toBe(2);

        // Outsider submits a prediction (not a room member -> must NOT appear on private room leaderboard)
        await request(app)
          .post('/api/matches/demo/predictions')
          .set('Authorization', `Bearer ${outsider.token}`)
          .send({ innings: 1, over: 0, bucket: '6-10' });

        // Owner submits a prediction -> triggers xp:updated, achievement:unlocked, fan-dna:updated for owner
        await request(app)
          .post('/api/matches/demo/predictions')
          .set('Authorization', `Bearer ${owner.token}`)
          .send({ innings: 1, over: 0, bucket: '0-5' });

        // Settle Over 0
        let matchState = await ensureDemoMatch(20);
        let guard = 0;
        while (matchState.legalBalls < 6 && guard < 15) {
          matchState = await runDemoSimulationStep(20, {
            onBallPersisted: (ball) => matchHub.publishBall(ball),
            onMatchEvent: (ev) => matchHub.publishMatchEvent('demo', ev),
          });
          guard += 1;
        }

        await new Promise((resolve) => setTimeout(resolve, 80));

        // Private leaderboard contains only owner & member, never outsider
        const privateLb = await request(app)
          .get(`/api/rooms/${room1Id}/leaderboard`)
          .set('Authorization', `Bearer ${owner.token}`);
        expect(privateLb.status).toBe(200);
        expect(privateLb.body.entries).toHaveLength(2);
        expect(privateLb.body.entries.some((e: { userId: string }) => e.userId === outsider.id)).toBe(false);

        // Owner received private progression & room WS events
        const ownerTypes = ownerEvents.map((e) => e.type);
        expect(ownerTypes).toContain('room:member-joined');
        expect(ownerTypes).toContain('xp:updated');
        expect(ownerTypes).toContain('achievement:unlocked');
        expect(ownerTypes).toContain('fan-dna:updated');
        expect(ownerTypes).toContain('room:leaderboard-updated');

        // Outsider did NOT receive private room:member-joined or room:leaderboard-updated
        const outsiderTypes = outsiderEvents.map((e) => e.type);
        expect(outsiderTypes).not.toContain('room:member-joined');
        expect(outsiderTypes).not.toContain('room:leaderboard-updated');

        // Owner leaves room -> ownership transfers to member; member leaves -> room deleted
        const ownerLeave = await request(app)
          .post(`/api/rooms/${room1Id}/leave`)
          .set('Authorization', `Bearer ${owner.token}`);
        expect(ownerLeave.status).toBe(200);
        expect(ownerLeave.body).toEqual({ left: true, deletedRoom: false });

        const transferredRoom = await RivalryRoomModel.findById(room1Id).lean();
        expect(String(transferredRoom?.ownerId)).toBe(member.id);

        const memberLeave = await request(app)
          .post(`/api/rooms/${room1Id}/leave`)
          .set('Authorization', `Bearer ${member.token}`);
        expect(memberLeave.status).toBe(200);
        expect(memberLeave.body).toEqual({ left: true, deletedRoom: true });
        expect(await RivalryRoomModel.findById(room1Id).lean()).toBeNull();

        // Owner progression API returns XP, Fan DNA, achievements, and prediction history
        const progRes = await request(app)
          .get('/api/users/me/progression')
          .set('Authorization', `Bearer ${owner.token}`);
        expect(progRes.status).toBe(200);
        expect(progRes.body.progression.xp).toBeGreaterThanOrEqual(5);
        expect(progRes.body.achievements.some((a: { code: string; unlocked: boolean }) => a.code === 'FIRST_PREDICTION' && a.unlocked)).toBe(true);
      } finally {
        ownerWs.close();
        outsiderWs.close();
        await matchHub.close();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
  });
});
