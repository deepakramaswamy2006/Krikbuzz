import http from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { wsBallEventSchema, type BallEvent, type WsBallEvent } from '@krikbuzz/shared';
import { app } from '../src/app.js';
import { BallModel } from '../src/models/Ball.js';
import { MatchModel } from '../src/models/Match.js';
import { ensureDemoMatch, runDemoSimulationStep } from '../src/services/matchSimulator.js';
import { MatchWebSocketHub } from '../src/ws/matchHub.js';
import {
  clearTestDatabase,
  startTestDatabase,
  stopTestDatabase,
} from './helpers/testDb.js';

function createWsCollector(url: string): {
  ws: WebSocket;
  events: WsBallEvent[];
  waitForOpen: () => Promise<void>;
  waitForCount: (count: number, timeoutMs?: number) => Promise<WsBallEvent[]>;
  close: () => Promise<void>;
} {
  const ws = new WebSocket(url);
  const events: WsBallEvent[] = [];
  const waiters: Array<() => void> = [];

  const notifyWaiters = () => {
    for (const resolve of waiters.splice(0)) resolve();
  };

  ws.on('message', (data) => {
    const parsed = wsBallEventSchema.parse(JSON.parse(String(data)));
    events.push(parsed);
    notifyWaiters();
  });

  const waitForOpen = () =>
    new Promise<void>((resolve, reject) => {
      if (ws.readyState === WebSocket.OPEN) {
        resolve();
        return;
      }
      ws.once('open', () => resolve());
      ws.once('error', (err) => reject(err));
      ws.once('unexpected-response', (_req, res) => {
        reject(new Error(`Unexpected HTTP status ${res.statusCode}`));
      });
    });

  const waitForCount = (count: number, timeoutMs = 5000) =>
    new Promise<WsBallEvent[]>((resolve, reject) => {
      if (events.length >= count) {
        resolve(events);
        return;
      }
      const timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for ${count} WS events (got ${events.length})`));
      }, timeoutMs);

      const check = () => {
        if (events.length >= count) {
          clearTimeout(timer);
          resolve(events);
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

  return { ws, events, waitForOpen, waitForCount, close };
}

function makePersistedBallDoc(seq: number, simulationCycle = 1) {
  const legalBallsBefore = seq - 1;
  return {
    matchId: 'demo',
    seq,
    innings: 1 as const,
    over: Math.floor(legalBallsBefore / 6),
    ball: (legalBallsBefore % 6) + 1,
    battingTeam: 'Coastal Strikers',
    bowlingTeam: 'Metro Titans',
    batter: 'Dev Arman',
    bowler: 'Neel Mercer',
    runs: seq % 2,
    batterRuns: seq % 2,
    extras: 0,
    extraType: 'none' as const,
    isLegal: true,
    isWicket: false,
    wicketType: 'none' as const,
    commentaryInput: `Ball ${seq}`,
    timestamp: new Date(),
    simulationCycle,
  };
}

describe('Phase 4 WebSocket Hub, Replay and Live Broadcasting', () => {
  let server: http.Server;
  let hub: MatchWebSocketHub;
  let wsBaseUrl: string;

  beforeAll(async () => {
    await startTestDatabase();
  }, 60_000);

  beforeEach(async () => {
    await clearTestDatabase();
    server = http.createServer(app);
    hub = new MatchWebSocketHub({ replayBatchSize: 50, heartbeatIntervalMs: 0 });
    hub.attach(server);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Expected TCP port');
    wsBaseUrl = `ws://127.0.0.1:${addr.port}`;
  });

  afterEachCleanup();

  function afterEachCleanup() {
    // Defined via beforeEach/afterEach cleanly
  }

  afterAll(async () => {
    await stopTestDatabase();
  });

  async function stopServerAndHub(): Promise<void> {
    await hub.close();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }

  describe('WebSocket contract validation', () => {
    it('accepts valid connections and rejects invalid matchId, invalid since, and unknown match', async () => {
      try {
        await ensureDemoMatch(20);

        const valid = createWsCollector(`${wsBaseUrl}/ws?matchId=demo&since=0`);
        await valid.waitForOpen();
        expect(hub.getSubscriberCount('demo')).toBe(1);
        await valid.close();

        const invalidMatch = createWsCollector(`${wsBaseUrl}/ws?matchId=bad!id&since=0`);
        await expect(invalidMatch.waitForOpen()).rejects.toThrow(/400/);

        const unknownMatch = createWsCollector(`${wsBaseUrl}/ws?matchId=unknown&since=0`);
        await expect(unknownMatch.waitForOpen()).rejects.toThrow(/404/);

        const negativeSince = createWsCollector(`${wsBaseUrl}/ws?matchId=demo&since=-1`);
        await expect(negativeSince.waitForOpen()).rejects.toThrow(/400/);

        const alphaSince = createWsCollector(`${wsBaseUrl}/ws?matchId=demo&since=abc`);
        await expect(alphaSince.waitForOpen()).rejects.toThrow(/400/);
      } finally {
        await stopServerAndHub();
      }
    });

    it('handles client ping and malformed messages safely without crashing', async () => {
      try {
        await ensureDemoMatch(20);
        const ws = new WebSocket(`${wsBaseUrl}/ws?matchId=demo&since=0`);
        await new Promise<void>((resolve) => ws.once('open', () => resolve()));

        const pongPromise = new Promise<string>((resolve) => {
          ws.once('message', (data) => resolve(String(data)));
        });
        ws.send('not-valid-json');
        ws.send(JSON.stringify({ type: 'ping' }));
        expect(JSON.parse(await pongPromise)).toEqual({ type: 'pong' });

        await new Promise<void>((resolve) => {
          ws.once('close', () => resolve());
          ws.close();
        });
      } finally {
        await stopServerAndHub();
      }
    });
  });

  describe('Live delivery and persistence gating', () => {
    it('broadcasts each persisted delivery to multiple connected subscribers in exact contract shape', async () => {
      try {
        await ensureDemoMatch(20);
        const clientA = createWsCollector(`${wsBaseUrl}/ws?matchId=demo&since=0`);
        const clientB = createWsCollector(`${wsBaseUrl}/ws?matchId=demo&since=0`);
        await Promise.all([clientA.waitForOpen(), clientB.waitForOpen()]);

        await runDemoSimulationStep(20, {
          onBallPersisted: (ball) => hub.publishBall(ball),
        });
        await runDemoSimulationStep(20, {
          onBallPersisted: (ball) => hub.publishBall(ball),
        });

        const [eventsA, eventsB] = await Promise.all([
          clientA.waitForCount(2),
          clientB.waitForCount(2),
        ]);

        expect(eventsA.map((e) => e.seq)).toEqual([1, 2]);
        expect(eventsB.map((e) => e.seq)).toEqual([1, 2]);
        expect(eventsA[0].type).toBe('ball');
        expect(eventsA[0].ball.seq).toBe(1);
        expect(eventsA[0].ball.matchId).toBe('demo');
        expect(eventsA).toEqual(eventsB);

        await Promise.all([clientA.close(), clientB.close()]);
      } finally {
        await stopServerAndHub();
      }
    });

    it('does not broadcast when persistence fails', async () => {
      try {
        await ensureDemoMatch(20);
        const client = createWsCollector(`${wsBaseUrl}/ws?matchId=demo&since=0`);
        await client.waitForOpen();

        const spy = vi
          .spyOn(MatchModel, 'findOneAndUpdate')
          .mockImplementationOnce((() => {
            throw new Error('Simulated persistence failure');
          }) as unknown as typeof MatchModel.findOneAndUpdate);

        await expect(
          runDemoSimulationStep(20, {
            onBallPersisted: (ball) => hub.publishBall(ball),
          }),
        ).rejects.toThrow('Simulated persistence failure');
        spy.mockRestore();

        await new Promise((resolve) => setTimeout(resolve, 60));
        expect(client.events).toHaveLength(0);
        expect(await BallModel.countDocuments({ matchId: 'demo' })).toBe(0);

        await client.close();
      } finally {
        await stopServerAndHub();
      }
    });
  });

  describe('Reconnect, missed-ball replay and race conditions', () => {
    it('replays missed balls 101..110 on reconnect and seamlessly delivers live ball 111', async () => {
      try {
        await ensureDemoMatch(20);
        const initialDocs = Array.from({ length: 100 }, (_, i) => makePersistedBallDoc(i + 1));
        await BallModel.insertMany(initialDocs);
        await MatchModel.updateOne({ matchId: 'demo' }, { $set: { lastSeq: 100, legalBalls: 100, overs: '16.4' } });

        // Client connects at since=98, receives 99 & 100, then disconnects
        const initialClient = createWsCollector(`${wsBaseUrl}/ws?matchId=demo&since=98`);
        await initialClient.waitForOpen();
        const initialEvents = await initialClient.waitForCount(2);
        expect(initialEvents.map((e) => e.seq)).toEqual([99, 100]);
        await initialClient.close();

        // Simulator persists balls 101..110 while client is disconnected
        const missedDocs = Array.from({ length: 10 }, (_, i) => makePersistedBallDoc(101 + i));
        await BallModel.insertMany(missedDocs);
        await MatchModel.updateOne({ matchId: 'demo' }, { $set: { lastSeq: 110, legalBalls: 110, overs: '18.2' } });

        // Reconnect with since=100
        const reconnected = createWsCollector(`${wsBaseUrl}/ws?matchId=demo&since=100`);
        await reconnected.waitForOpen();
        const replayed = await reconnected.waitForCount(10);
        expect(replayed.map((e) => e.seq)).toEqual([101, 102, 103, 104, 105, 106, 107, 108, 109, 110]);

        // Live ball 111 arrives seamlessly
        await runDemoSimulationStep(20, {
          onBallPersisted: (ball) => hub.publishBall(ball),
        });
        const withLive = await reconnected.waitForCount(11);
        expect(withLive.map((e) => e.seq)).toEqual([101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111]);

        await reconnected.close();
      } finally {
        await stopServerAndHub();
      }
    });

    it('replays > 200 missed balls without skipping or duplicating while live balls arrive mid-replay', async () => {
      try {
        await ensureDemoMatch(50);
        // Persist 220 missed balls (exceeds 200 page cap; hub batch size is 50 -> 5 batches)
        const docs = Array.from({ length: 220 }, (_, i) => makePersistedBallDoc(i + 1));
        await BallModel.insertMany(docs);
        await MatchModel.updateOne({ matchId: 'demo' }, { $set: { lastSeq: 220 } });

        // Connect with since=0 while simultaneously publishing live balls 221, 222, 223 during replay
        const client = createWsCollector(`${wsBaseUrl}/ws?matchId=demo&since=0`);
        await client.waitForOpen();

        const liveBalls: BallEvent[] = [221, 222, 223].map((seq) => ({
          ...makePersistedBallDoc(seq),
          timestamp: new Date().toISOString(),
        }));
        for (const liveBall of liveBalls) {
          hub.publishBall(liveBall);
        }

        const received = await client.waitForCount(223, 8000);
        expect(received).toHaveLength(223);
        expect(received.every((event, index) => event.seq === index + 1)).toBe(true);

        await client.close();
      } finally {
        await stopServerAndHub();
      }
    });
  });
});
