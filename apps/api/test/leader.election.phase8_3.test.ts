import http from 'node:http';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import { WebSocket } from 'ws';
import { wsServerEventSchema, type BallEvent, type WsServerEvent } from '@krikbuzz/shared';
import { app } from '../src/app.js';
import {
  connectDatabase,
  disconnectDatabase,
  markDatabaseDisconnected,
} from '../src/db/connection.js';
import { seedAdmin } from '../src/db/seedAdmin.js';
import { BallModel } from '../src/models/Ball.js';
import { MatchModel } from '../src/models/Match.js';
import {
  claimMatchLeadership,
  ensureDemoMatch,
  MatchSimulatorService,
  matchSimulator,
  runDemoSimulationStep,
  StaleLeaderError,
} from '../src/services/matchSimulator.js';
import { InMemoryRedisCluster, RedisService, redisService } from '../src/services/redis.js';
import { SimulatorLeaseManager } from '../src/services/simulatorLease.js';
import { MatchWebSocketHub } from '../src/ws/matchHub.js';
import { clearTestDatabase, startTestDatabase, stopTestDatabase } from './helpers/testDb.js';

function connectWsClient(url: string) {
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

  const waitForBallCount = (count: number, timeoutMs = 4000) =>
    new Promise<BallEvent[]>((resolve, reject) => {
      const collect = () =>
        events
          .filter((e): e is Extract<WsServerEvent, { type: 'ball' }> => e.type === 'ball')
          .map((e) => e.ball);

      const initial = collect();
      if (initial.length >= count) {
        resolve(initial);
        return;
      }
      const timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for ${count} balls; saw ${collect().length}`));
      }, timeoutMs);
      const check = () => {
        const balls = collect();
        if (balls.length >= count) {
          clearTimeout(timer);
          resolve(balls);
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

  return { events, waitForOpen, waitForBallCount, close };
}

async function createIsolatedNode(
  instanceId: string,
  cluster: InMemoryRedisCluster,
  leaseTtlMs = 5_000,
) {
  const redis = new RedisService();
  redis.setAdapterFactory(() => cluster.createAdapter());
  await redis.initialize();

  const leaseManager = new SimulatorLeaseManager({
    ownerId: instanceId,
    redis,
  });

  const simulator = new MatchSimulatorService({
    instanceId,
    redis,
    leaseManager,
    leaseConfig: {
      leaseTtlMs,
      renewIntervalMs: Math.floor(leaseTtlMs / 3),
      followerRetryMs: 1200,
    },
    now: () => cluster.now(),
  });

  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;

  const hub = new MatchWebSocketHub();
  hub.attach(server);
  await hub.attachRedisPubSub(redis);

  const unsubBall = simulator.onBallPersisted((ball) => {
    hub.publishBall(ball);
  });
  const unsubMatch = simulator.onMatchEvent((ev) => {
    hub.publishMatchEvent(ev.type === 'crowd:updated' ? ev.crowd.matchId : ev.matchId, ev);
  });

  return {
    instanceId,
    redis,
    leaseManager,
    simulator,
    hub,
    wsBaseUrl: `ws://127.0.0.1:${port}/ws`,
    async shutdown() {
      unsubBall();
      unsubMatch();
      await simulator.stop();
      await hub.close();
      await redis.shutdown();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/**
 * Multi-instance distributed coordination test suite.
 * Note: Uses isolated InMemoryRedisCluster (mocked Redis transport) + MongoMemoryServer
 * because no local Redis server or running Docker daemon is present in this environment.
 */
describe('Phase 8.3 Multi-Instance Simulator Leader Election & Crash Recovery (mocked Redis)', () => {
  beforeAll(async () => {
    await startTestDatabase();
  }, 60_000);

  beforeEach(async () => {
    await matchSimulator.stop();
    await clearTestDatabase();
    redisService.resetForTests();
    await ensureDemoMatch();
  });

  afterEach(async () => {
    await matchSimulator.stop();
    await redisService.shutdown();
    redisService.resetForTests();
  });

  afterAll(async () => {
    await stopTestDatabase();
  });

  it('elects one leader A (fence #1), keeps B as follower, delivers only via A, and fans out balls to both WS hubs', async () => {
    const cluster = new InMemoryRedisCluster();
    const nodeA = await createIsolatedNode('node-a', cluster);
    const nodeB = await createIsolatedNode('node-b', cluster);

    try {
      await nodeA.simulator.start(10_000);
      await nodeB.simulator.start(10_000);

      const statusA = await nodeA.simulator.refreshDistributedStatus();
      const statusB = await nodeB.simulator.refreshDistributedStatus();

      expect(statusA.leadershipState).toBe('LEADER');
      expect(statusA.fencingToken).toBe(1);
      expect(statusA.leaseOwner).toBe('node-a');
      expect(statusA.canSimulateLocally).toBe(true);

      expect(statusB.leadershipState).toBe('FOLLOWER');
      expect(statusB.leaseOwner).toBe('node-a');
      expect(statusB.fencingToken).toBe(1);
      expect(statusB.canSimulateLocally).toBe(false);

      // Verify MongoDB recorded fencing token #1 for node-a
      const matchDoc = await MatchModel.findOne({ matchId: 'demo' }).lean();
      expect(matchDoc?.fencingToken).toBe(1);
      expect(matchDoc?.leaderInstanceId).toBe('node-a');

      // Connect WS clients to both A and B
      const clientA = connectWsClient(`${nodeA.wsBaseUrl}?matchId=demo&since=0`);
      const clientB = connectWsClient(`${nodeB.wsBaseUrl}?matchId=demo&since=0`);
      await Promise.all([clientA.waitForOpen(), clientB.waitForOpen()]);

      // Follower tick must produce zero balls
      await nodeB.simulator.tick();
      expect(await BallModel.countDocuments({ matchId: 'demo' })).toBe(0);

      // Leader tick produces seq #1 and publishes across Redis Pub/Sub to both hubs
      await nodeA.simulator.tick();
      const [ballsA, ballsB] = await Promise.all([
        clientA.waitForBallCount(1),
        clientB.waitForBallCount(1),
      ]);

      expect(ballsA.map((b) => b.seq)).toEqual([1]);
      expect(ballsB.map((b) => b.seq)).toEqual([1]);

      // Manual simulation allowed on A, rejected with 409 on follower B
      const stepRes = await nodeA.simulator.simulateSingleStep();
      expect(stepRes.ball?.seq).toBe(2);
      await expect(nodeB.simulator.simulateSingleStep()).rejects.toMatchObject({ status: 409 });

      const [ballsA2, ballsB2] = await Promise.all([
        clientA.waitForBallCount(2),
        clientB.waitForBallCount(2),
      ]);
      expect(ballsA2.map((b) => b.seq)).toEqual([1, 2]);
      expect(ballsB2.map((b) => b.seq)).toEqual([1, 2]);

      await Promise.all([clientA.close(), clientB.close()]);
    } finally {
      await Promise.all([nodeA.shutdown(), nodeB.shutdown()]);
    }
  });

  it('recovers from leader A crash/lease expiry, promotes B with token #2, resumes contiguous seq, and blocks stale-leader writes', async () => {
    const cluster = new InMemoryRedisCluster();
    const nodeA = await createIsolatedNode('node-a', cluster, 3_000);
    const nodeB = await createIsolatedNode('node-b', cluster, 3_000);

    try {
      await nodeA.simulator.start(10_000);
      await nodeB.simulator.start(10_000);

      // Node A generates 3 deliveries (seq 1..3)
      await nodeA.simulator.tick();
      await nodeA.simulator.tick();
      await nodeA.simulator.tick();
      expect(await BallModel.countDocuments({ matchId: 'demo' })).toBe(3);

      // Simulate A crashing silently (stop local timers WITHOUT releasing its Redis lease)
      const clientB = connectWsClient(`${nodeB.wsBaseUrl}?matchId=demo&since=0`);
      await clientB.waitForOpen();
      await clientB.waitForBallCount(3);

      // Advance cluster clock beyond TTL -> A's lease expires -> B wins election
      cluster.advanceTime(4_000);
      const promoted = await nodeB.simulator.reconcileLeadership();
      expect(promoted).toBe(true);

      const statusB = nodeB.simulator.getDistributedStatus();
      expect(statusB.leadershipState).toBe('LEADER');
      expect(statusB.fencingToken).toBe(2);
      expect(statusB.leaseOwner).toBe('node-b');

      // Node B resumes strictly from seq 4 without resetting or replaying 1..3
      await nodeB.simulator.tick();
      const bBalls = await clientB.waitForBallCount(4);
      expect(bBalls.map((b) => b.seq)).toEqual([1, 2, 3, 4]);

      // CRITICAL FENCING TEST: Stale leader A tries to persist with old token #1 AFTER B holds #2
      await expect(
        runDemoSimulationStep(undefined, {
          skipReconcile: true,
          expectedFencingToken: 1,
        }),
      ).rejects.toBeInstanceOf(StaleLeaderError);

      // Verify A's live tick also self-revokes upon StaleLeaderError if A hadn't noticed lease expiry yet
      // (A's next tick triggers renewal which sees owner != node-a OR if stale token reached Mongo, Mongo rejects)
      await nodeA.simulator.tick();
      expect(nodeA.simulator.getDistributedStatus().leadershipState).toBe('FOLLOWER');

      // Ensure MongoDB balls remain strictly contiguous 1..4 with zero duplicates
      const persisted = await BallModel.find({ matchId: 'demo' }).sort({ seq: 1 }).lean();
      expect(persisted.map((b) => b.seq)).toEqual([1, 2, 3, 4]);

      // Also verify reconnecting WS client on B replays missed balls 2..4 then gets live 5
      const reconnectingClient = connectWsClient(`${nodeB.wsBaseUrl}?matchId=demo&since=1`);
      await reconnectingClient.waitForOpen();
      const replayed = await reconnectingClient.waitForBallCount(3);
      expect(replayed.map((b) => b.seq)).toEqual([2, 3, 4]);

      await nodeB.simulator.tick();
      const withLive = await reconnectingClient.waitForBallCount(4);
      expect(withLive.map((b) => b.seq)).toEqual([2, 3, 4, 5]);

      await Promise.all([clientB.close(), reconnectingClient.close()]);
    } finally {
      await Promise.all([nodeA.shutdown(), nodeB.shutdown()]);
    }
  });

  it('pauses deliveries during Redis outage, prevents uncoordinated writes, and resumes cleanly after Redis recovers', async () => {
    const cluster = new InMemoryRedisCluster();
    const nodeA = await createIsolatedNode('node-a', cluster, 4_000);

    try {
      await nodeA.simulator.start(10_000);
      await nodeA.simulator.tick();
      expect(await BallModel.countDocuments({ matchId: 'demo' })).toBe(1);

      // Redis goes down
      cluster.setDown(true);
      await nodeA.simulator.renewLeadership();

      const downStatus = nodeA.simulator.getDistributedStatus();
      expect(downStatus.leadershipState).toBe('PAUSED_REDIS_UNAVAILABLE');
      expect(downStatus.canSimulateLocally).toBe(false);
      expect(nodeA.simulator.getLifecycleState()).toBe('PAUSED');

      // Ticking while Redis is unavailable must NOT write any balls
      await nodeA.simulator.tick();
      expect(await BallModel.countDocuments({ matchId: 'demo' })).toBe(1);

      // Redis recovers -> prior unrenewed lease blocks immediate re-acquire until TTL expires,
      // then nodeA cleanly wins token #2 and resumes from seq #2.
      cluster.setDown(false);
      await nodeA.simulator.reconcileLeadership();
      expect(nodeA.simulator.getDistributedStatus().leadershipState).toBe('FOLLOWER');

      cluster.advanceTime(4_500);
      await nodeA.simulator.reconcileLeadership();
      expect(nodeA.simulator.getDistributedStatus().leadershipState).toBe('LEADER');
      expect(nodeA.simulator.getDistributedStatus().fencingToken).toBe(2);
      await nodeA.simulator.tick();

      const persisted = await BallModel.find({ matchId: 'demo' }).sort({ seq: 1 }).lean();
      expect(persisted.map((b) => b.seq)).toEqual([1, 2]);
    } finally {
      await nodeA.shutdown();
    }
  });

  it('never broadcasts unpersisted deliveries during a MongoDB outage while holding a Redis lease', async () => {
    const cluster = new InMemoryRedisCluster();
    const nodeA = await createIsolatedNode('node-a', cluster, 5_000);
    const seenBalls: BallEvent[] = [];
    nodeA.simulator.onBallPersisted((b) => seenBalls.push(b));

    try {
      await nodeA.simulator.start(10_000);
      await nodeA.simulator.tick();
      expect(seenBalls.length).toBe(1);

      const originalUri = mongoose.connection.host;
      expect(originalUri).toBeTruthy();

      await disconnectDatabase();
      markDatabaseDisconnected(new Error('Simulated Mongo outage'));
      await nodeA.simulator.tick();

      // Still paused and zero extra balls broadcast
      expect(nodeA.simulator.getState()).toBe('paused_db_outage');
      expect(seenBalls.length).toBe(1);
    } finally {
      await connectDatabase();
      await nodeA.shutdown();
    }
  });

  it('releases lease safely on graceful shutdown of A so B promotes immediately without waiting TTL, and enforces HTTP simulate rejection on follower', async () => {
    const cluster = new InMemoryRedisCluster();
    redisService.setAdapterFactory(() => cluster.createAdapter());
    await redisService.initialize();

    await seedAdmin({
      email: 'ops.phase83@example.com',
      password: 'AdminPassword1234!',
      name: 'Ops Admin 8.3',
    });
    const loginRes = await request(app).post('/api/auth/login').send({
      email: 'ops.phase83@example.com',
      password: 'AdminPassword1234!',
    });
    const adminToken = loginRes.body.token as string;

    // Another active leader already holds Redis lease
    const externalLease = new SimulatorLeaseManager({
      ownerId: 'remote-leader-node',
      redis: redisService,
    });
    const acq = await externalLease.acquireWithFence('demo', 10_000);
    expect(acq.acquired).toBe(true);
    await claimMatchLeadership('demo', 'remote-leader-node', acq.fencingToken!);

    // Start local global matchSimulator -> becomes FOLLOWER
    await matchSimulator.start(10_000);
    const followerHttpStatus = await request(app)
      .get('/api/admin/matches/demo/status')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(followerHttpStatus.status).toBe(200);
    expect(followerHttpStatus.body.leadershipState).toBe('FOLLOWER');
    expect(followerHttpStatus.body.leaseOwner).toBe('remote-leader-node');
    expect(followerHttpStatus.body.canSimulateLocally).toBe(false);

    // Manual simulation on follower HTTP endpoint must reject with HTTP 409
    const followerSimulate = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(followerSimulate.status).toBe(409);

    // Another node trying to release externalLease cannot release it
    const rogue = new SimulatorLeaseManager({ ownerId: 'rogue', redis: redisService });
    expect(await rogue.release('demo')).toBe(false);

    // External leader shuts down gracefully and releases its lease immediately
    expect(await externalLease.release('demo')).toBe(true);

    // Local follower reconciles immediately and takes over leadership cleanly
    expect(await matchSimulator.reconcileLeadership()).toBe(true);
    const leaderSimulate = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(leaderSimulate.status).toBe(200);
    expect(leaderSimulate.body.ball.seq).toBe(1);
  });
});
