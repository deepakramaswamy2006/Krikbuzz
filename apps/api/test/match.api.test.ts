import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { app } from '../src/app.js';
import { BallModel } from '../src/models/Ball.js';
import { MatchModel } from '../src/models/Match.js';
import { isDuplicateKeyError } from '../src/models/User.js';
import { computeInningsFromBalls } from '../src/services/scoreboard.js';
import {
  ensureDemoMatch,
  matchSimulator,
  runDemoSimulationStep,
} from '../src/services/matchSimulator.js';
import {
  clearTestDatabase,
  startTestDatabase,
  stopTestDatabase,
} from './helpers/testDb.js';

describe('Match persistence, simulator lifecycle and Match API', () => {
  beforeAll(async () => {
    await startTestDatabase();
  }, 60_000);

  beforeEach(async () => {
    await matchSimulator.stop();
    await clearTestDatabase();
  });

  afterAll(async () => {
    await matchSimulator.stop();
    await stopTestDatabase();
  });

  describe('Persistence and simulator recovery', () => {
    it('persists deliveries with monotonically increasing seq and updates scoreboard consistently', async () => {
      await ensureDemoMatch(20);
      await runDemoSimulationStep(20);
      await runDemoSimulationStep(20);
      const afterThree = await runDemoSimulationStep(20);

      expect(afterThree.matchId).toBe('demo');
      expect(afterThree.lastSeq).toBe(3);

      const balls = await BallModel.find({ matchId: 'demo' }).sort({ seq: 1 }).lean();
      expect(balls.map((b) => b.seq)).toEqual([1, 2, 3]);

      const derived = computeInningsFromBalls(balls);
      expect(afterThree.runs).toBe(derived.runs);
      expect(afterThree.wickets).toBe(derived.wickets);
      expect(afterThree.legalBalls).toBe(derived.legalBalls);
      expect(afterThree.overs).toBe(derived.overs);
      expect(afterThree.runRate).toBe(derived.runRate);
    });

    it('rejects duplicate (matchId, seq) inserts at the MongoDB index level', async () => {
      await ensureDemoMatch(20);
      await runDemoSimulationStep(20);
      const existing = await BallModel.findOne({ matchId: 'demo', seq: 1 }).lean();
      expect(existing).not.toBeNull();

      let caught: unknown;
      try {
        await BallModel.create({
          matchId: 'demo',
          seq: 1,
          innings: 1,
          over: 0,
          ball: 1,
          battingTeam: 'Coastal Strikers',
          bowlingTeam: 'Metro Titans',
          batter: 'Dev Arman',
          bowler: 'Neel Mercer',
          runs: 0,
          batterRuns: 0,
          extras: 0,
          extraType: 'none',
          isLegal: true,
          isWicket: false,
          wicketType: 'none',
          commentaryInput: 'Duplicate test',
          timestamp: new Date(),
          simulationCycle: 1,
        });
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeDefined();
      expect(isDuplicateKeyError(caught)).toBe(true);
    });

    it('resumes from stored state and sequence number after server restart', async () => {
      await ensureDemoMatch(20);
      await runDemoSimulationStep(20);
      const beforeRestart = await runDemoSimulationStep(20);

      // Simulate restart by re-initializing match from DB
      const resumed = await ensureDemoMatch(20);
      expect(resumed.lastSeq).toBe(beforeRestart.lastSeq);
      expect(resumed.runs).toBe(beforeRestart.runs);
      expect(resumed.overs).toBe(beforeRestart.overs);

      const afterRestart = await runDemoSimulationStep(20);
      expect(afterRestart.lastSeq).toBe(beforeRestart.lastSeq + 1);

      const balls = await BallModel.find({ matchId: 'demo' }).sort({ seq: 1 }).lean();
      expect(balls.map((b) => b.seq)).toEqual([1, 2, 3]);
    });

    it('does not publish or advance sequence when match update fails', async () => {
      await ensureDemoMatch(20);
      await runDemoSimulationStep(20);

      const spy = vi
        .spyOn(MatchModel, 'findOneAndUpdate')
        .mockImplementationOnce((() => {
          throw new Error('Simulated transient DB failure');
        }) as unknown as typeof MatchModel.findOneAndUpdate);

      await expect(runDemoSimulationStep(20)).rejects.toThrow('Simulated transient DB failure');
      spy.mockRestore();

      const match = await MatchModel.findOne({ matchId: 'demo' }).lean();
      const balls = await BallModel.find({ matchId: 'demo' }).lean();
      expect(match?.lastSeq).toBe(1);
      expect(balls).toHaveLength(1);
    });

    it('completes a full two-innings match lifecycle and starts a new cycle without resetting seq', async () => {
      await ensureDemoMatch(1); // 1-over match for fast full-cycle verification
      let latest = await ensureDemoMatch(1);

      const observedStatuses = new Set<string>([latest.status]);
      let guard = 0;
      while (latest.simulationCycle < 2 && guard < 60) {
        latest = await runDemoSimulationStep(1);
        observedStatuses.add(latest.status);
        guard += 1;
      }

      expect(latest.simulationCycle).toBe(2);
      expect(latest.status).toBe('INNINGS_1');
      expect(latest.runs).toBe(0);
      expect(latest.lastSeq).toBeGreaterThan(2);
      expect(observedStatuses.has('INNINGS_1')).toBe(true);
      expect(observedStatuses.has('INNINGS_BREAK')).toBe(true);
      expect(observedStatuses.has('INNINGS_2')).toBe(true);
      expect(observedStatuses.has('COMPLETE')).toBe(true);

      const balls = await BallModel.find({ matchId: 'demo' }).sort({ seq: 1 }).lean();
      expect(balls.length).toBe(latest.lastSeq);
      expect(balls.every((b, idx) => b.seq === idx + 1)).toBe(true);
    });

    it('runs autonomously on an interval and prevents concurrent ticks', async () => {
      process.env.SIMULATOR_INTERVAL_MS = '60';
      try {
        await matchSimulator.start(60);
        expect(matchSimulator.isRunning()).toBe(true);

        // Concurrent ticks should coalesce rather than duplicating seq
        await Promise.all([matchSimulator.tick(), matchSimulator.tick()]);
        await new Promise((resolve) => setTimeout(resolve, 180));
        await matchSimulator.stop();
        expect(matchSimulator.isRunning()).toBe(false);

        const match = await MatchModel.findOne({ matchId: 'demo' }).lean();
        expect(match?.lastSeq).toBeGreaterThanOrEqual(2);
      } finally {
        delete process.env.SIMULATOR_INTERVAL_MS;
      }
    });
  });

  describe('Match and ball history API endpoints', () => {
    it('lists matches and returns demo match details with recent balls', async () => {
      await ensureDemoMatch(20);
      await runDemoSimulationStep(20);
      await runDemoSimulationStep(20);

      const listRes = await request(app).get('/api/matches');
      expect(listRes.status).toBe(200);
      expect(listRes.body.matches).toHaveLength(1);
      expect(listRes.body.matches[0].matchId).toBe('demo');

      const detailRes = await request(app).get('/api/matches/demo');
      expect(detailRes.status).toBe(200);
      expect(detailRes.body.match.matchId).toBe('demo');
      expect(detailRes.body.match.battingTeam).toBe('Coastal Strikers');
      expect(detailRes.body.match.bowlingTeam).toBe('Metro Titans');
      expect(detailRes.body.match.lastSeq).toBe(2);
      expect(detailRes.body.recentBalls).toHaveLength(2);
      expect(detailRes.body.recentBalls.map((b: { seq: number }) => b.seq)).toEqual([1, 2]);
    });

    it('returns balls sorted ascending and supports since & limit replay pagination', async () => {
      await ensureDemoMatch(20);
      for (let i = 0; i < 5; i++) {
        await runDemoSimulationStep(20);
      }

      const allRes = await request(app).get('/api/matches/demo/balls');
      expect(allRes.status).toBe(200);
      expect(Object.keys(allRes.body)).toEqual(['balls']);
      expect(allRes.body.balls.map((b: { seq: number }) => b.seq)).toEqual([1, 2, 3, 4, 5]);

      const page1 = await request(app).get('/api/matches/demo/balls?since=2&limit=2');
      expect(page1.status).toBe(200);
      expect(page1.body.balls.map((b: { seq: number }) => b.seq)).toEqual([3, 4]);

      const page2 = await request(app).get('/api/matches/demo/balls?since=4&limit=2');
      expect(page2.status).toBe(200);
      expect(page2.body.balls.map((b: { seq: number }) => b.seq)).toEqual([5]);
    });

    it('rejects invalid parameters with 400 and unknown match with 404', async () => {
      await ensureDemoMatch(20);

      expect((await request(app).get('/api/matches/unknown')).status).toBe(404);
      expect((await request(app).get('/api/matches/unknown/balls')).status).toBe(404);

      expect((await request(app).get('/api/matches/demo/balls?since=-1')).status).toBe(400);
      expect((await request(app).get('/api/matches/demo/balls?since=abc')).status).toBe(400);
      expect((await request(app).get('/api/matches/demo/balls?limit=0')).status).toBe(400);
      expect((await request(app).get('/api/matches/demo/balls?limit=999')).status).toBe(400);
    });
  });
});
