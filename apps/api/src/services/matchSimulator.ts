import type {
  AdminSimulationEvent,
  AdminSimulationLifecycle,
  BallEvent,
  LeadershipTransition,
  MatchDetail,
  MatchStatus,
  SimulatorLeadershipState,
  WsCrowdUpdatedEvent,
  WsLeaderboardUpdatedEvent,
  WsPredictionLockedEvent,
  WsPredictionSettledEvent,
} from '@krikbuzz/shared';
import mongoose, { type ClientSession } from 'mongoose';
import {
  getDemoMaxOvers,
  getSimulatorIntervalMs,
  getSimulatorLeaseConfig,
} from '../config.js';
import {
  computeBackoffDelayMs,
  isDatabaseConnected,
  isTransientDatabaseError,
  markDatabaseDisconnected,
  onDatabaseStateChange,
} from '../db/connection.js';
import { logger } from '../logger.js';
import { BallModel, serializeBall, type BallFields } from '../models/Ball.js';
import { MatchModel, type MatchFields } from '../models/Match.js';
import {
  applyDeliveryToInnings,
  formatOvers,
  updateBattersAndBowlers,
} from '../engine/scoring.js';
import {
  DEMO_MATCH_ID,
  DEMO_TEAMS,
  createInitialInningsRosterState,
  generateDeterministicDelivery,
  getRosterForTeam,
} from '../engine/simulatorGenerator.js';
import { ensureAiOverPrediction } from './aiPrediction.js';
import { lockOverPredictions, settleOverPredictions } from './predictions.js';
import { redisService, type RedisService } from './redis.js';
import { computeInningsFromBalls } from './scoreboard.js';
import { SimulatorLeaseManager, simulatorLeaseManager } from './simulatorLease.js';

export type SimulatorMatchEvent =
  | WsPredictionLockedEvent
  | WsPredictionSettledEvent
  | WsLeaderboardUpdatedEvent
  | WsCrowdUpdatedEvent;

const BREAK_PAUSE_TICKS = 2;
const MAX_CONSECUTIVE_TICK_FAILURES = 8;

export type SimulatorState = 'idle' | 'running' | 'paused' | 'paused_db_outage' | 'stopped';

export class SimulatorControlError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'SimulatorControlError';
    this.status = status;
  }
}

export class StaleLeaderError extends Error {
  constructor(message = 'Stale simulator leader fencing token rejected.') {
    super(message);
    this.name = 'StaleLeaderError';
  }
}

/**
 * Atomically stamps the current leader's monotonic fencing token onto the Match
 * document in MongoDB so any older leader with a lower token fails conditional writes.
 */
export async function claimMatchLeadership(
  matchId: string,
  ownerId: string,
  fencingToken: number,
): Promise<boolean> {
  const updated = await MatchModel.findOneAndUpdate(
    {
      matchId,
      $or: [
        { fencingToken: { $exists: false } },
        { fencingToken: { $lt: fencingToken } },
        { fencingToken, leaderInstanceId: ownerId },
      ],
    },
    {
      $set: {
        fencingToken,
        leaderInstanceId: ownerId,
      },
    },
    { returnDocument: 'after' },
  ).lean<MatchFields | null>();

  return Boolean(updated);
}

function supportsMongoTransactions(): boolean {
  try {
    const client = mongoose.connection.getClient() as unknown as {
      topology?: { description?: { type?: string } };
    };
    const topologyType = client?.topology?.description?.type;
    return (
      topologyType === 'ReplicaSetWithPrimary' ||
      topologyType === 'ReplicaSetNoPrimary' ||
      topologyType === 'Sharded' ||
      topologyType === 'LoadBalanced'
    );
  } catch {
    return false;
  }
}

function isTransactionUnsupportedError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { code?: unknown; message?: unknown };
  return (
    candidate.code === 20 ||
    (typeof candidate.message === 'string' &&
      candidate.message.toLowerCase().includes('transaction numbers are only allowed'))
  );
}

export async function ensureDemoMatch(maxOvers = getDemoMaxOvers()): Promise<MatchFields> {
  const existing = await MatchModel.findOne({ matchId: DEMO_MATCH_ID }).lean<MatchFields | null>();
  if (existing) {
    return reconcileDemoMatchIfNeeded(existing);
  }

  const initialRoster = createInitialInningsRosterState(
    DEMO_TEAMS.team1.name,
    DEMO_TEAMS.team2.name,
  );

  try {
    const created = await MatchModel.create({
      matchId: DEMO_MATCH_ID,
      title: `${DEMO_TEAMS.team1.name} vs ${DEMO_TEAMS.team2.name}`,
      status: 'INNINGS_1',
      format: 'T20',
      venue: 'Harbour Oval',
      maxOvers,
      team1: { name: DEMO_TEAMS.team1.name, shortName: DEMO_TEAMS.team1.shortName },
      team2: { name: DEMO_TEAMS.team2.name, shortName: DEMO_TEAMS.team2.shortName },
      currentInnings: 1,
      battingTeam: DEMO_TEAMS.team1.name,
      bowlingTeam: DEMO_TEAMS.team2.name,
      runs: 0,
      wickets: 0,
      legalBalls: 0,
      overs: '0.0',
      runRate: 0,
      target: null,
      inningsHistory: [],
      ...initialRoster,
      simulationCycle: 1,
      lastSeq: 0,
      breakTicksRemaining: 0,
      startedAt: new Date(),
    });
    logger.info({ matchId: DEMO_MATCH_ID, simulationCycle: 1 }, 'Initialized demo match');
    return created.toObject();
  } catch (error) {
    // Handle concurrent initialization race safely
    const fallback = await MatchModel.findOne({ matchId: DEMO_MATCH_ID }).lean<MatchFields | null>();
    if (fallback) return reconcileDemoMatchIfNeeded(fallback);
    throw error;
  }
}

async function reconcileDemoMatchIfNeeded(match: MatchFields): Promise<MatchFields> {
  const latestBall = await BallModel.findOne({ matchId: match.matchId })
    .sort({ seq: -1 })
    .lean<BallFields | null>();

  if (!latestBall || latestBall.seq <= match.lastSeq) {
    return match;
  }

  // Recover from a non-transactional crash between Ball insert and Match update.
  const currentInningsBalls = await BallModel.find({
    matchId: match.matchId,
    simulationCycle: latestBall.simulationCycle,
    innings: latestBall.innings,
  })
    .sort({ seq: 1 })
    .lean<BallFields[]>();

  const summary = computeInningsFromBalls(currentInningsBalls);
  const repaired = await MatchModel.findOneAndUpdate(
    { matchId: match.matchId, lastSeq: match.lastSeq },
    {
      $set: {
        lastSeq: latestBall.seq,
        simulationCycle: latestBall.simulationCycle,
        currentInnings: latestBall.innings,
        battingTeam: latestBall.battingTeam,
        bowlingTeam: latestBall.bowlingTeam,
        runs: summary.runs,
        wickets: summary.wickets,
        legalBalls: summary.legalBalls,
        overs: summary.overs,
        runRate: summary.runRate,
      },
    },
    { returnDocument: 'after' },
  ).lean<MatchFields | null>();

  logger.warn(
    {
      matchId: match.matchId,
      previousLastSeq: match.lastSeq,
      recoveredLastSeq: latestBall.seq,
    },
    'Reconciled demo match state from persisted balls',
  );

  return repaired ?? match;
}

async function applyStepWithSession(
  match: MatchFields,
  session?: ClientSession,
  expectedFencingToken?: number,
): Promise<{ match: MatchFields; persistedBall: BallEvent | null }> {
  const fencingFilter =
    expectedFencingToken !== undefined ? { fencingToken: expectedFencingToken } : {};

  if (expectedFencingToken !== undefined && (match.fencingToken ?? 0) !== expectedFencingToken) {
    throw new StaleLeaderError(
      `Stale fencing token ${expectedFencingToken} rejected (current MongoDB token: ${match.fencingToken ?? 0}).`,
    );
  }

  if (match.status === 'INNINGS_BREAK') {
    if (match.breakTicksRemaining > 1) {
      const updated = await MatchModel.findOneAndUpdate(
        {
          matchId: match.matchId,
          lastSeq: match.lastSeq,
          status: 'INNINGS_BREAK',
          ...fencingFilter,
        },
        { $set: { breakTicksRemaining: match.breakTicksRemaining - 1 } },
        { returnDocument: 'after', session },
      ).lean<MatchFields | null>();
      if (!updated) {
        if (expectedFencingToken !== undefined) {
          throw new StaleLeaderError('Fencing check failed during innings break update.');
        }
        throw new Error('Concurrent match update during innings break.');
      }
      return { match: updated, persistedBall: null };
    }

    // Transition INNINGS_BREAK -> INNINGS_2
    const nextBattingTeam = match.team2.name;
    const nextBowlingTeam = match.team1.name;
    const rosterState = createInitialInningsRosterState(nextBattingTeam, nextBowlingTeam);

    const updated = await MatchModel.findOneAndUpdate(
      {
        matchId: match.matchId,
        lastSeq: match.lastSeq,
        status: 'INNINGS_BREAK',
        ...fencingFilter,
      },
      {
        $set: {
          status: 'INNINGS_2',
          currentInnings: 2,
          battingTeam: nextBattingTeam,
          bowlingTeam: nextBowlingTeam,
          runs: 0,
          wickets: 0,
          legalBalls: 0,
          overs: '0.0',
          runRate: 0,
          breakTicksRemaining: 0,
          ...rosterState,
        },
      },
      { returnDocument: 'after', session },
    ).lean<MatchFields | null>();
    if (!updated) {
      if (expectedFencingToken !== undefined) {
        throw new StaleLeaderError('Fencing check failed starting innings 2.');
      }
      throw new Error('Concurrent match update starting innings 2.');
    }
    logger.info(
      { matchId: match.matchId, simulationCycle: updated.simulationCycle, target: updated.target },
      'Started second innings',
    );
    return { match: updated, persistedBall: null };
  }

  if (match.status === 'COMPLETE') {
    if (match.breakTicksRemaining > 1) {
      const updated = await MatchModel.findOneAndUpdate(
        {
          matchId: match.matchId,
          lastSeq: match.lastSeq,
          status: 'COMPLETE',
          ...fencingFilter,
        },
        { $set: { breakTicksRemaining: match.breakTicksRemaining - 1 } },
        { returnDocument: 'after', session },
      ).lean<MatchFields | null>();
      if (!updated) {
        if (expectedFencingToken !== undefined) {
          throw new StaleLeaderError('Fencing check failed during match completion.');
        }
        throw new Error('Concurrent match update during match completion.');
      }
      return { match: updated, persistedBall: null };
    }

    // Transition COMPLETE -> NEW_CYCLE -> INNINGS_1 (preserve monotonic lastSeq)
    const nextCycle = match.simulationCycle + 1;
    const rosterState = createInitialInningsRosterState(match.team1.name, match.team2.name);

    const updated = await MatchModel.findOneAndUpdate(
      {
        matchId: match.matchId,
        lastSeq: match.lastSeq,
        status: 'COMPLETE',
        ...fencingFilter,
      },
      {
        $set: {
          status: 'INNINGS_1',
          currentInnings: 1,
          battingTeam: match.team1.name,
          bowlingTeam: match.team2.name,
          runs: 0,
          wickets: 0,
          legalBalls: 0,
          overs: '0.0',
          runRate: 0,
          target: null,
          inningsHistory: [],
          simulationCycle: nextCycle,
          breakTicksRemaining: 0,
          startedAt: new Date(),
          ...rosterState,
        },
      },
      { returnDocument: 'after', session },
    ).lean<MatchFields | null>();
    if (!updated) {
      if (expectedFencingToken !== undefined) {
        throw new StaleLeaderError('Fencing check failed starting new simulation cycle.');
      }
      throw new Error('Concurrent match update starting new simulation cycle.');
    }
    logger.info(
      { matchId: match.matchId, simulationCycle: nextCycle, lastSeq: updated.lastSeq },
      'Started new simulation cycle',
    );
    return { match: updated, persistedBall: null };
  }

  // Active innings delivery: INNINGS_1 or INNINGS_2
  const nextSeq = match.lastSeq + 1;
  const battingRoster = getRosterForTeam(match.battingTeam).batters;
  const bowlingRoster = getRosterForTeam(match.bowlingTeam).bowlers;

  const currentBatters =
    match.currentBatters.length > 0
      ? match.currentBatters
      : createInitialInningsRosterState(match.battingTeam, match.bowlingTeam).currentBatters;
  const striker = currentBatters.find((b) => b.onStrike)?.name ?? currentBatters[0]?.name ?? battingRoster[0];
  const nonStriker = currentBatters.find((b) => !b.onStrike)?.name ?? currentBatters[1]?.name ?? battingRoster[1];
  const bowler = match.currentBowlerName ?? bowlingRoster[0];

  const generated = generateDeterministicDelivery({
    simulationCycle: match.simulationCycle,
    seq: nextSeq,
    striker,
    nonStriker,
    bowler,
    wickets: match.wickets,
  });

  const step = applyDeliveryToInnings(
    {
      innings: match.currentInnings,
      runs: match.runs,
      wickets: match.wickets,
      legalBalls: match.legalBalls,
      target: match.target,
      maxOvers: match.maxOvers,
    },
    generated,
  );

  const participants = updateBattersAndBowlers({
    batters: currentBatters,
    nextBatterIndex: match.nextBatterIndex,
    battingOrder: battingRoster,
    bowlerStats: match.bowlerStats ?? [],
    currentBowlerName: bowler,
    bowlingOrder: bowlingRoster,
    delivery: generated,
    newLegalBalls: step.legalBalls,
    inningsComplete: step.inningsComplete,
  });

  const ballDoc: BallFields = {
    matchId: match.matchId,
    seq: nextSeq,
    innings: match.currentInnings,
    over: step.over,
    ball: step.ball,
    battingTeam: match.battingTeam,
    bowlingTeam: match.bowlingTeam,
    batter: striker,
    bowler,
    runs: step.totalDeliveryRuns,
    batterRuns: generated.batterRuns,
    extras: generated.extras,
    extraType: generated.extraType,
    isLegal: generated.isLegal,
    isWicket: generated.isWicket,
    wicketType: generated.wicketType,
    ...(generated.dismissedBatter ? { dismissedBatter: generated.dismissedBatter } : {}),
    commentaryInput: generated.commentaryInput,
    timestamp: new Date(),
    simulationCycle: match.simulationCycle,
  };

  if (!session && expectedFencingToken !== undefined) {
    const stillLeader = await MatchModel.exists({
      matchId: match.matchId,
      fencingToken: expectedFencingToken,
    });
    if (!stillLeader) {
      throw new StaleLeaderError(
        `Stale fencing token ${expectedFencingToken} detected before speculative ball insert.`,
      );
    }
  }

  let insertedSpeculativeBall = false;
  if (session) {
    await BallModel.create([ballDoc], { session });
  } else {
    await BallModel.create(ballDoc);
    insertedSpeculativeBall = true;
  }

  let nextStatus: MatchStatus = match.status;
  let nextTarget = match.target;
  let nextBreakTicks = 0;
  const nextInningsHistory = [...match.inningsHistory];

  if (step.inningsComplete) {
    nextInningsHistory.push({
      innings: match.currentInnings,
      battingTeam: match.battingTeam,
      bowlingTeam: match.bowlingTeam,
      runs: step.runs,
      wickets: step.wickets,
      legalBalls: step.legalBalls,
      overs: step.overs,
      runRate: step.runRate,
    });

    if (match.currentInnings === 1) {
      nextStatus = 'INNINGS_BREAK';
      nextTarget = step.runs + 1;
      nextBreakTicks = BREAK_PAUSE_TICKS;
    } else {
      nextStatus = 'COMPLETE';
      nextBreakTicks = BREAK_PAUSE_TICKS;
    }
  }

  try {
    const updated = await MatchModel.findOneAndUpdate(
      {
        matchId: match.matchId,
        lastSeq: match.lastSeq,
        status: match.status,
        ...fencingFilter,
      },
      {
        $set: {
          status: nextStatus,
          runs: step.runs,
          wickets: step.wickets,
          legalBalls: step.legalBalls,
          overs: step.overs,
          runRate: step.runRate,
          target: nextTarget,
          inningsHistory: nextInningsHistory,
          currentBatters: participants.batters,
          nextBatterIndex: participants.nextBatterIndex,
          bowlerStats: participants.bowlerStats,
          currentBowlerName: participants.currentBowlerName,
          lastSeq: nextSeq,
          breakTicksRemaining: nextBreakTicks,
        },
      },
      { returnDocument: 'after', session },
    ).lean<MatchFields | null>();

    if (!updated) {
      if (expectedFencingToken !== undefined) {
        throw new StaleLeaderError(
          `Fencing check failed during ball ${nextSeq} commit; rolling back.`,
        );
      }
      throw new Error('Conditional match update failed due to concurrent modification.');
    }

    logger.debug(
      {
        matchId: match.matchId,
        seq: nextSeq,
        cycle: match.simulationCycle,
        innings: match.currentInnings,
        score: `${step.runs}/${step.wickets}`,
        overs: step.overs,
      },
      'Simulated delivery persisted',
    );

    return { match: updated, persistedBall: serializeBall(ballDoc) };
  } catch (error) {
    // Compensate only if THIS caller inserted the non-transactional speculative ball
    // (never delete another leader's committed ball on duplicate-key E11000).
    if (!session && insertedSpeculativeBall) {
      await BallModel.deleteOne({ matchId: match.matchId, seq: nextSeq }).catch(() => undefined);
    }
    throw error;
  }
}

export async function runDemoSimulationStep(
  maxOvers = getDemoMaxOvers(),
  options?: {
    skipReconcile?: boolean;
    expectedFencingToken?: number;
    onBallPersisted?: (ball: BallEvent) => void;
    onMatchEvent?: (event: SimulatorMatchEvent) => void;
  },
): Promise<MatchFields> {
  const match = options?.skipReconcile
    ? ((await MatchModel.findOne({ matchId: DEMO_MATCH_ID }).lean<MatchFields | null>()) ??
      (await ensureDemoMatch(maxOvers)))
    : await ensureDemoMatch(maxOvers);

  const wicketsBeforeStep = match.wickets;
  let stepResult: { match: MatchFields; persistedBall: BallEvent | null } | null = null;

  if (supportsMongoTransactions()) {
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        const fresh = await MatchModel.findOne({ matchId: match.matchId })
          .session(session)
          .lean<MatchFields | null>();
        if (!fresh) throw new Error('Demo match missing inside transaction.');
        stepResult = await applyStepWithSession(fresh, session, options?.expectedFencingToken);
      });
    } catch (error) {
      if (!isTransactionUnsupportedError(error)) {
        throw error;
      }
      // Fallback for standalone topology
      stepResult = await applyStepWithSession(match, undefined, options?.expectedFencingToken);
    } finally {
      await session.endSession();
    }
  } else {
    stepResult = await applyStepWithSession(match, undefined, options?.expectedFencingToken);
  }

  if (!stepResult) {
    throw new Error('Simulation step completed without updated match state.');
  }

  const { match: updatedMatch, persistedBall } = stepResult;

  // Publish and process over prediction lifecycle ONLY after persistence commits.
  if (persistedBall) {
    if (options?.onBallPersisted) {
      options.onBallPersisted(persistedBall);
    }

    const lockResult = await lockOverPredictions({
      match: updatedMatch,
      innings: persistedBall.innings,
      over: persistedBall.over,
      wicketsBeforeOver: persistedBall.ball === 1 ? wicketsBeforeStep : updatedMatch.wickets,
    });

    if (lockResult.lockedNow && options?.onMatchEvent) {
      options.onMatchEvent({
        type: 'prediction:locked',
        matchId: updatedMatch.matchId,
        simulationCycle: updatedMatch.simulationCycle,
        innings: persistedBall.innings,
        over: persistedBall.over,
        lockedCount: lockResult.lockedCount,
        crowd: lockResult.crowd,
      });
      options.onMatchEvent({
        type: 'crowd:updated',
        crowd: lockResult.crowd,
      });
    }

    const inningsEnded =
      updatedMatch.status === 'INNINGS_BREAK' || updatedMatch.status === 'COMPLETE';
    const overEnded =
      (persistedBall.isLegal &&
        updatedMatch.legalBalls > 0 &&
        updatedMatch.legalBalls % 6 === 0) ||
      inningsEnded;

    if (!inningsEnded && persistedBall.over + 1 < updatedMatch.maxOvers) {
      await ensureAiOverPrediction({
        matchId: updatedMatch.matchId,
        simulationCycle: updatedMatch.simulationCycle,
        innings: persistedBall.innings,
        over: persistedBall.over + 1,
        maxOvers: updatedMatch.maxOvers,
        currentWickets: updatedMatch.wickets,
      });
    }

    if (overEnded) {
      const settleResult = await settleOverPredictions({
        match: updatedMatch,
        innings: persistedBall.innings,
        over: persistedBall.over,
      });

      if (settleResult.settledNow && options?.onMatchEvent) {
        options.onMatchEvent({
          type: 'prediction:settled',
          matchId: updatedMatch.matchId,
          simulationCycle: updatedMatch.simulationCycle,
          innings: persistedBall.innings,
          over: persistedBall.over,
          actualRuns: settleResult.actualRuns,
          actualBucket: settleResult.actualBucket,
          settledCount: settleResult.settledCount,
          aiPrediction: settleResult.aiPrediction,
        });
        options.onMatchEvent({
          type: 'leaderboard:updated',
          matchId: updatedMatch.matchId,
          simulationCycle: updatedMatch.simulationCycle,
          entries: settleResult.topLeaderboard,
        });
      }
    }
  } else if (updatedMatch.status === 'INNINGS_1' || updatedMatch.status === 'INNINGS_2') {
    // Prepare initial AI statistical prediction before over 0 begins on new innings/cycle.
    await ensureAiOverPrediction({
      matchId: updatedMatch.matchId,
      simulationCycle: updatedMatch.simulationCycle,
      innings: updatedMatch.currentInnings,
      over: 0,
      maxOvers: updatedMatch.maxOvers,
      currentWickets: 0,
    });
  }

  return updatedMatch;
}

export type SimulatorLeaseConfig = ReturnType<typeof getSimulatorLeaseConfig>;

export interface MatchSimulatorOptions {
  instanceId?: string;
  redis?: RedisService;
  leaseManager?: SimulatorLeaseManager;
  leaseConfig?: SimulatorLeaseConfig;
  now?: () => number;
}

export interface DistributedLeadershipStatus {
  instanceId: string;
  leadershipState: SimulatorLeadershipState;
  leaseOwner: string | null;
  fencingToken: number | null;
  leaseExpiresAt: string | null;
  lastLeaseRenewalAt: string | null;
  canSimulateLocally: boolean;
  lastFailureReason: string | null;
  leadershipHistory: LeadershipTransition[];
}

const LEASE_SAFETY_MARGIN_MS = 250;

export class MatchSimulatorService {
  readonly instanceId: string;
  private readonly redis: RedisService;
  private readonly leaseManager: SimulatorLeaseManager;
  private readonly customLeaseConfig: SimulatorLeaseConfig | null;
  private readonly nowFn: () => number;

  private timer: ReturnType<typeof setInterval> | null = null;
  private renewTimer: ReturnType<typeof setInterval> | null = null;
  private electionTimer: ReturnType<typeof setInterval> | null = null;
  private startInFlight: Promise<void> | null = null;
  private inFlight: Promise<void> | null = null;
  private renewInFlight: Promise<boolean> | null = null;
  private electionInFlight: Promise<boolean> | null = null;

  private stopped = true;
  private manualPaused = false;
  private state: SimulatorState = 'idle';
  private intervalMs = getSimulatorIntervalMs();
  private consecutiveFailures = 0;
  private nextAllowedTickAt = 0;
  private needsReconcile = true;
  private unsubscribeDb: (() => void) | null = null;
  private ballListeners = new Set<(ball: BallEvent) => void>();
  private matchEventListeners = new Set<(event: SimulatorMatchEvent) => void>();
  private recentEvents: AdminSimulationEvent[] = [];
  private eventSeq = 1;

  private leadershipState: SimulatorLeadershipState = 'STOPPED';
  private localFencingToken: number | null = null;
  private observedFencingToken: number | null = null;
  private mongoClaimedToken: number | null = null;
  private leaseOwner: string | null = null;
  private leaseExpiresAtMs: number | null = null;
  private lastLeaseRenewalAtMs: number | null = null;
  private lastFailureReason: string | null = null;
  private leadershipHistory: LeadershipTransition[] = [];
  private leadershipTransitionSeq = 1;

  constructor(options?: MatchSimulatorOptions) {
    this.redis = options?.redis ?? redisService;
    this.leaseManager =
      options?.leaseManager ??
      (options?.redis || options?.instanceId
        ? new SimulatorLeaseManager({
            ownerId: options?.instanceId,
            redis: this.redis,
          })
        : simulatorLeaseManager);
    this.instanceId = options?.instanceId ?? this.leaseManager.ownerId;
    this.customLeaseConfig = options?.leaseConfig ?? null;
    this.nowFn = options?.now ?? (() => Date.now());
  }

  private getLeaseConfig(): SimulatorLeaseConfig {
    return this.customLeaseConfig ?? getSimulatorLeaseConfig();
  }

  private isDistributedMode(): boolean {
    return this.redis.getStatusSnapshot().configured;
  }

  private transitionLeadership(
    to: SimulatorLeadershipState,
    fencingToken: number | null,
    reason: string,
  ): void {
    const from = this.leadershipState;
    this.leadershipState = to;
    if (from === to) return;

    const entry: LeadershipTransition = {
      id: `lead-tr-${this.leadershipTransitionSeq++}`,
      from,
      to,
      fencingToken,
      reason,
      timestamp: new Date(this.nowFn()).toISOString(),
    };
    this.leadershipHistory = [entry, ...this.leadershipHistory].slice(0, 20);
  }

  private clearLeaderTimers(): void {
    if (this.renewTimer) {
      clearInterval(this.renewTimer);
      this.renewTimer = null;
    }
    if (this.electionTimer) {
      clearInterval(this.electionTimer);
      this.electionTimer = null;
    }
  }

  private ensureElectionTimer(): void {
    if (this.stopped || !this.isDistributedMode() || this.electionTimer) return;
    const { followerRetryMs } = this.getLeaseConfig();
    this.electionTimer = setInterval(() => {
      void this.reconcileLeadership();
    }, followerRetryMs);
    this.electionTimer.unref?.();
  }

  private ensureRenewTimer(): void {
    if (this.stopped || !this.isDistributedMode() || this.renewTimer) return;
    const { renewIntervalMs } = this.getLeaseConfig();
    this.renewTimer = setInterval(() => {
      void this.renewLeadership();
    }, renewIntervalMs);
    this.renewTimer.unref?.();
  }

  private revokeLocalLeadership(
    nextState: Extract<SimulatorLeadershipState, 'FOLLOWER' | 'PAUSED_REDIS_UNAVAILABLE' | 'STOPPED'>,
    reason: string,
    newOwner: string | null = null,
    observedToken: number | null = this.observedFencingToken,
  ): void {
    if (this.renewTimer) {
      clearInterval(this.renewTimer);
      this.renewTimer = null;
    }
    this.localFencingToken = null;
    this.mongoClaimedToken = null;
    this.observedFencingToken = observedToken;
    this.leaseOwner = newOwner;
    if (nextState !== 'FOLLOWER') {
      this.leaseExpiresAtMs = null;
    }
    this.lastFailureReason = reason;
    this.transitionLeadership(nextState, observedToken, reason);
    logger.warn(
      { matchId: DEMO_MATCH_ID, instanceId: this.instanceId, nextState, reason },
      'Distributed simulator leadership revoked',
    );
    if (!this.stopped && this.isDistributedMode()) {
      this.ensureElectionTimer();
    }
  }

  private async ensureMongoClaimed(): Promise<boolean> {
    if (this.localFencingToken === null) return false;
    if (!isDatabaseConnected()) return false;
    if (this.mongoClaimedToken === this.localFencingToken) return true;

    await ensureDemoMatch();
    const claimed = await claimMatchLeadership(
      DEMO_MATCH_ID,
      this.instanceId,
      this.localFencingToken,
    );
    if (!claimed) {
      await this.leaseManager.release(DEMO_MATCH_ID).catch(() => false);
      const inspected = await this.leaseManager.inspect(DEMO_MATCH_ID).catch(() => null);
      this.revokeLocalLeadership(
        'FOLLOWER',
        'MongoDB fencing check rejected lower token during claim',
        inspected?.ownerId ?? null,
        inspected?.fencingToken ?? null,
      );
      return false;
    }
    this.mongoClaimedToken = this.localFencingToken;
    return true;
  }

  async renewLeadership(): Promise<boolean> {
    if (this.stopped || !this.isDistributedMode() || this.localFencingToken === null) {
      return false;
    }
    if (this.renewInFlight) return this.renewInFlight;

    const task = (async () => {
      if (!this.redis.isConnected()) {
        this.revokeLocalLeadership(
          'PAUSED_REDIS_UNAVAILABLE',
          'Redis disconnected before lease renewal',
          null,
          this.localFencingToken,
        );
        return false;
      }

      const { leaseTtlMs } = this.getLeaseConfig();
      try {
        const renewed = await this.leaseManager.renew(DEMO_MATCH_ID, leaseTtlMs);
        if (renewed) {
          const now = this.nowFn();
          this.lastLeaseRenewalAtMs = now;
          this.leaseExpiresAtMs = now + leaseTtlMs;
          this.leaseOwner = this.instanceId;
          this.lastFailureReason = null;
          return true;
        }

        const inspected = await this.leaseManager.inspect(DEMO_MATCH_ID).catch(() => null);
        this.leaseExpiresAtMs =
          inspected && inspected.ttlMs > 0 ? this.nowFn() + inspected.ttlMs : null;
        this.revokeLocalLeadership(
          'FOLLOWER',
          'Lease renewal failed; ownership expired or transferred',
          inspected?.ownerId ?? null,
          inspected?.fencingToken ?? this.observedFencingToken,
        );
        return false;
      } catch (error) {
        const reason =
          error instanceof Error ? `Redis renewal error: ${error.message}` : 'Redis renewal error';
        this.revokeLocalLeadership('PAUSED_REDIS_UNAVAILABLE', reason, null, this.localFencingToken);
        return false;
      }
    })();

    this.renewInFlight = task.finally(() => {
      this.renewInFlight = null;
    });
    return this.renewInFlight;
  }

  async reconcileLeadership(): Promise<boolean> {
    if (this.stopped) return false;
    if (!this.isDistributedMode()) {
      this.leadershipState = 'SINGLE_INSTANCE';
      this.leaseOwner = this.instanceId;
      return true;
    }
    if (this.electionInFlight) return this.electionInFlight;

    const task = (async () => {
      if (!this.redis.isConnected()) {
        // Attempt a lightweight ping if adapter exists in case connection recovered passively.
        const pingRes = await this.redis.ping().catch(() => ({ state: 'unavailable' as const }));
        if (pingRes.state !== 'connected') {
          if (this.localFencingToken !== null || this.leadershipState === 'LEADER') {
            this.revokeLocalLeadership(
              'PAUSED_REDIS_UNAVAILABLE',
              'Redis unavailable for leader election',
              null,
              this.localFencingToken,
            );
          } else {
            this.leaseOwner = null;
            this.leaseExpiresAtMs = null;
            this.lastFailureReason = 'Redis unavailable for leader election';
            this.transitionLeadership(
              'PAUSED_REDIS_UNAVAILABLE',
              this.observedFencingToken,
              'Redis unavailable for leader election',
            );
            this.ensureElectionTimer();
          }
          return false;
        }
      }

      // Already leader: verify renewal keeps holding lease cleanly.
      if (this.leadershipState === 'LEADER' && this.localFencingToken !== null) {
        return this.renewLeadership();
      }

      const { leaseTtlMs } = this.getLeaseConfig();
      try {
        const acq = await this.leaseManager.acquireWithFence(DEMO_MATCH_ID, leaseTtlMs);
        if (acq.acquired && acq.fencingToken !== null) {
          this.localFencingToken = acq.fencingToken;
          this.observedFencingToken = acq.fencingToken;
          this.mongoClaimedToken = null;
          this.leaseOwner = this.instanceId;
          const now = this.nowFn();
          this.lastLeaseRenewalAtMs = now;
          this.leaseExpiresAtMs = now + leaseTtlMs;
          this.needsReconcile = true;

          if (isDatabaseConnected()) {
            const ok = await this.ensureMongoClaimed();
            if (!ok) return false;
          }

          if (this.electionTimer) {
            clearInterval(this.electionTimer);
            this.electionTimer = null;
          }
          this.lastFailureReason = null;
          this.transitionLeadership(
            'LEADER',
            acq.fencingToken,
            `Acquired simulator lease (fence #${acq.fencingToken})`,
          );
          this.ensureRenewTimer();
          this.recordAdminEvent(
            'start',
            `Instance ${this.instanceId.slice(0, 8)} acquired simulator leadership (token #${acq.fencingToken})`,
          );
          logger.info(
            {
              matchId: DEMO_MATCH_ID,
              instanceId: this.instanceId,
              fencingToken: acq.fencingToken,
              leaseTtlMs,
            },
            'Simulator instance elected leader',
          );
          return true;
        }

        const inspected = await this.leaseManager.inspect(DEMO_MATCH_ID).catch(() => null);
        this.localFencingToken = null;
        this.mongoClaimedToken = null;
        this.leaseOwner = inspected?.ownerId ?? null;
        this.observedFencingToken = inspected?.fencingToken ?? this.observedFencingToken;
        this.leaseExpiresAtMs =
          inspected && inspected.ttlMs > 0 ? this.nowFn() + inspected.ttlMs : null;
        this.lastFailureReason = null;
        this.transitionLeadership(
          'FOLLOWER',
          this.observedFencingToken,
          inspected?.ownerId
            ? `Following active leader ${inspected.ownerId}`
            : 'Following active leader',
        );
        this.ensureElectionTimer();
        return false;
      } catch (error) {
        const reason =
          error instanceof Error ? `Redis election error: ${error.message}` : 'Redis election error';
        this.revokeLocalLeadership('PAUSED_REDIS_UNAVAILABLE', reason, null, this.observedFencingToken);
        return false;
      }
    })();

    this.electionInFlight = task.finally(() => {
      this.electionInFlight = null;
    });
    return this.electionInFlight;
  }

  private recordAdminEvent(
    type: AdminSimulationEvent['type'],
    detail: string,
    seq: number | null = null,
  ): void {
    const entry: AdminSimulationEvent = {
      id: `sim-evt-${this.eventSeq++}`,
      type,
      matchId: DEMO_MATCH_ID,
      seq,
      detail,
      timestamp: new Date().toISOString(),
    };
    this.recentEvents = [entry, ...this.recentEvents].slice(0, 25);
  }

  onBallPersisted(listener: (ball: BallEvent) => void): () => void {
    this.ballListeners.add(listener);
    return () => {
      this.ballListeners.delete(listener);
    };
  }

  onMatchEvent(listener: (event: SimulatorMatchEvent) => void): () => void {
    this.matchEventListeners.add(listener);
    return () => {
      this.matchEventListeners.delete(listener);
    };
  }

  private emitMatchEvent(event: SimulatorMatchEvent): void {
    for (const listener of this.matchEventListeners) {
      try {
        listener(event);
      } catch (error) {
        logger.error(
          {
            type: event.type,
            error: error instanceof Error ? error.message : 'ListenerError',
          },
          'Match event listener failed',
        );
      }
    }
  }

  private emitBallPersisted(ball: BallEvent): void {
    for (const listener of this.ballListeners) {
      try {
        listener(ball);
      } catch (error) {
        logger.error(
          {
            matchId: ball.matchId,
            seq: ball.seq,
            error: error instanceof Error ? error.message : 'ListenerError',
          },
          'Ball listener failed',
        );
      }
    }
  }

  async start(intervalMs = getSimulatorIntervalMs()): Promise<void> {
    if (this.timer) return;
    if (this.startInFlight) return this.startInFlight;

    this.startInFlight = (async () => {
      if (this.timer) return;
      this.intervalMs = intervalMs;
      this.stopped = false;
      this.manualPaused = false;
      this.consecutiveFailures = 0;
      this.nextAllowedTickAt = 0;
      this.needsReconcile = true;
      this.mongoClaimedToken = null;

      if (!this.unsubscribeDb) {
        this.unsubscribeDb = onDatabaseStateChange((dbState) => {
          if (this.stopped) return;
          if (dbState === 'disconnected' || dbState === 'unconfigured') {
            if (this.state !== 'paused_db_outage') {
              this.state = 'paused_db_outage';
              this.needsReconcile = true;
              this.recordAdminEvent('db_pause', 'Paused automatically due to database outage');
              logger.warn(
                { matchId: DEMO_MATCH_ID },
                'Simulator paused during database outage',
              );
            }
          } else if (dbState === 'connected' && this.state === 'paused_db_outage') {
            this.consecutiveFailures = 0;
            this.nextAllowedTickAt = 0;
            this.needsReconcile = true;
            if (this.manualPaused) {
              this.state = 'paused';
            } else {
              this.state = 'running';
              this.recordAdminEvent('db_resume', 'Resumed automatically after database recovery');
              logger.info(
                { matchId: DEMO_MATCH_ID },
                'Simulator resumed after database reconnection',
              );
            }
          }
        });
      }

      if (this.isDistributedMode()) {
        await this.reconcileLeadership();
      } else {
        this.leaseOwner = this.instanceId;
        this.localFencingToken = null;
        this.transitionLeadership('SINGLE_INSTANCE', null, 'Single-instance simulator mode');
      }

      if (isDatabaseConnected()) {
        if (!this.isDistributedMode() || this.leadershipState === 'LEADER') {
          await ensureDemoMatch();
          if (this.isDistributedMode() && this.localFencingToken !== null) {
            await this.ensureMongoClaimed();
          }
          this.needsReconcile = false;
        }
        this.state = 'running';
        if (!this.isDistributedMode() || this.leadershipState === 'LEADER') {
          this.recordAdminEvent('start', `Simulation started (${intervalMs}ms interval)`);
        }
        logger.info(
          {
            matchId: DEMO_MATCH_ID,
            intervalMs,
            instanceId: this.instanceId,
            leadershipState: this.leadershipState,
          },
          'Match simulator started',
        );
      } else {
        this.state = 'paused_db_outage';
        this.recordAdminEvent('db_pause', 'Initialized paused waiting for database connection');
        logger.warn(
          { matchId: DEMO_MATCH_ID, intervalMs, leadershipState: this.leadershipState },
          'Match simulator initialized in paused outage state until database connects',
        );
      }

      if (!this.stopped) {
        this.timer = setInterval(() => {
          void this.tick();
        }, intervalMs);
        this.timer.unref?.();
      }
    })().finally(() => {
      this.startInFlight = null;
    });

    return this.startInFlight;
  }

  async tick(): Promise<void> {
    if (this.stopped || this.manualPaused || this.inFlight) return;

    const distributed = this.isDistributedMode();
    if (distributed) {
      if (this.leadershipState !== 'LEADER' || this.localFencingToken === null) {
        return;
      }
      if (!this.redis.isConnected()) {
        this.revokeLocalLeadership(
          'PAUSED_REDIS_UNAVAILABLE',
          'Redis unavailable prior to simulation tick',
          null,
          this.localFencingToken,
        );
        return;
      }
      if (
        this.leaseExpiresAtMs !== null &&
        this.nowFn() >= this.leaseExpiresAtMs - LEASE_SAFETY_MARGIN_MS
      ) {
        const renewed = await this.renewLeadership();
        if (!renewed || this.leadershipState !== 'LEADER' || this.localFencingToken === null) {
          return;
        }
      }
    }

    if (!isDatabaseConnected()) {
      if (this.state !== 'paused_db_outage') {
        this.state = 'paused_db_outage';
        this.needsReconcile = true;
        logger.warn({ matchId: DEMO_MATCH_ID }, 'Simulator paused; database disconnected');
      }
      return;
    }

    if (this.state === 'paused_db_outage') {
      this.consecutiveFailures = 0;
      this.nextAllowedTickAt = 0;
      this.needsReconcile = true;
      this.state = 'running';
      logger.info({ matchId: DEMO_MATCH_ID }, 'Simulator resumed after database recovery');
    }

    if (Date.now() < this.nextAllowedTickAt) {
      return;
    }

    const expectedToken = distributed ? (this.localFencingToken ?? undefined) : undefined;
    if (distributed && expectedToken === undefined) {
      return;
    }

    const run = (async () => {
      try {
        if (distributed) {
          const claimed = await this.ensureMongoClaimed();
          if (!claimed) return;
        }

        await runDemoSimulationStep(getDemoMaxOvers(), {
          skipReconcile: !this.needsReconcile,
          ...(expectedToken !== undefined ? { expectedFencingToken: expectedToken } : {}),
          onBallPersisted: (ball) => this.emitBallPersisted(ball),
          onMatchEvent: (event) => this.emitMatchEvent(event),
        });
        this.needsReconcile = false;
        this.consecutiveFailures = 0;
        this.nextAllowedTickAt = 0;
        this.lastFailureReason = null;
      } catch (error) {
        if (error instanceof StaleLeaderError) {
          const inspected = distributed
            ? await this.leaseManager.inspect(DEMO_MATCH_ID).catch(() => null)
            : null;
          if (distributed && this.localFencingToken !== null) {
            await this.leaseManager.release(DEMO_MATCH_ID).catch(() => false);
          }
          this.revokeLocalLeadership(
            'FOLLOWER',
            error.message,
            inspected?.ownerId ?? null,
            inspected?.fencingToken ?? this.observedFencingToken,
          );
          return;
        }

        this.consecutiveFailures += 1;
        this.needsReconcile = true;
        this.lastFailureReason =
          error instanceof Error ? error.message : 'Simulator persistence error';

        if (isTransientDatabaseError(error)) {
          markDatabaseDisconnected(error);
          this.state = 'paused_db_outage';
          logger.warn(
            {
              matchId: DEMO_MATCH_ID,
              error: error instanceof Error ? error.name : 'TransientDatabaseError',
            },
            'Simulator paused due to transient database connection failure',
          );
          return;
        }

        const backoffMs = computeBackoffDelayMs(
          this.consecutiveFailures,
          this.intervalMs,
          30_000,
        );
        this.nextAllowedTickAt = Date.now() + backoffMs;
        logger.error(
          {
            matchId: DEMO_MATCH_ID,
            consecutiveFailures: this.consecutiveFailures,
            backoffMs,
            error: error instanceof Error ? error.message : 'Unknown simulator error',
          },
          'Simulator tick failed; backing off before retry',
        );

        if (this.consecutiveFailures >= MAX_CONSECUTIVE_TICK_FAILURES) {
          this.state = 'paused_db_outage';
          logger.error(
            { matchId: DEMO_MATCH_ID, consecutiveFailures: this.consecutiveFailures },
            'Simulator paused after repeated persistence failures until database reconnects',
          );
        }
      } finally {
        this.inFlight = null;
      }
    })();

    this.inFlight = run;
    await run;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.manualPaused = false;
    this.state = 'stopped';
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.clearLeaderTimers();
    if (this.unsubscribeDb) {
      this.unsubscribeDb();
      this.unsubscribeDb = null;
    }
    if (this.inFlight) {
      await this.inFlight;
    }
    if (this.renewInFlight) {
      await this.renewInFlight.catch(() => false);
    }
    if (this.electionInFlight) {
      await this.electionInFlight.catch(() => false);
    }
    if (this.isDistributedMode() && this.localFencingToken !== null) {
      await this.leaseManager.release(DEMO_MATCH_ID).catch(() => false);
    }
    this.localFencingToken = null;
    this.mongoClaimedToken = null;
    this.leaseOwner = null;
    this.leaseExpiresAtMs = null;
    this.transitionLeadership('STOPPED', this.observedFencingToken, 'Simulator stopped cleanly');
    this.recordAdminEvent('stop', 'Simulation stopped');
    logger.info({ matchId: DEMO_MATCH_ID, instanceId: this.instanceId }, 'Match simulator stopped');
  }

  async adminStart(intervalMs = getSimulatorIntervalMs()): Promise<{ changed: boolean }> {
    if (!isDatabaseConnected()) {
      throw new SimulatorControlError(503, 'Database unavailable');
    }
    if (this.timer && !this.stopped) {
      throw new SimulatorControlError(
        409,
        this.manualPaused
          ? 'Simulation is currently paused; use resume instead.'
          : 'Simulation is already running.',
      );
    }
    await this.start(intervalMs);
    return { changed: true };
  }

  async adminPause(): Promise<{ changed: boolean }> {
    if (!isDatabaseConnected()) {
      throw new SimulatorControlError(503, 'Database unavailable');
    }
    if (this.stopped || !this.timer) {
      return { changed: false };
    }
    if (this.isDistributedMode() && this.leadershipState !== 'LEADER') {
      throw new SimulatorControlError(
        409,
        'Pause rejected: this instance is not the active simulator leader.',
      );
    }
    if (this.manualPaused) {
      return { changed: false };
    }
    this.manualPaused = true;
    if (this.state !== 'paused_db_outage') {
      this.state = 'paused';
    }
    if (this.inFlight) {
      await this.inFlight;
    }
    this.recordAdminEvent('pause', 'Simulation paused by administrator');
    logger.info({ matchId: DEMO_MATCH_ID }, 'Match simulator paused by administrator');
    return { changed: true };
  }

  async adminResume(): Promise<{ changed: boolean }> {
    if (!isDatabaseConnected()) {
      throw new SimulatorControlError(503, 'Database unavailable');
    }
    if (this.stopped || !this.timer) {
      throw new SimulatorControlError(
        409,
        'Simulation is stopped; start simulation before resuming.',
      );
    }
    if (this.isDistributedMode() && this.leadershipState !== 'LEADER') {
      throw new SimulatorControlError(
        409,
        'Resume rejected: this instance is not the active simulator leader.',
      );
    }
    if (!this.manualPaused && this.state === 'running') {
      return { changed: false };
    }
    this.manualPaused = false;
    this.consecutiveFailures = 0;
    this.nextAllowedTickAt = 0;
    this.needsReconcile = true;
    this.state = isDatabaseConnected() ? 'running' : 'paused_db_outage';
    this.recordAdminEvent('resume', 'Simulation resumed by administrator');
    logger.info({ matchId: DEMO_MATCH_ID, state: this.state }, 'Match simulator resumed by administrator');
    return { changed: true };
  }

  async simulateSingleStep(): Promise<{
    match: MatchDetail;
    ball: BallEvent | null;
    simulatorState: AdminSimulationLifecycle;
  }> {
    if (!isDatabaseConnected()) {
      throw new SimulatorControlError(503, 'Database unavailable');
    }

    const distributed = this.isDistributedMode();
    if (distributed) {
      if (!this.redis.isConnected()) {
        throw new SimulatorControlError(
          503,
          'Manual simulation step unavailable: Redis coordination is disconnected.',
        );
      }
      if (this.leadershipState !== 'LEADER' || this.localFencingToken === null) {
        throw new SimulatorControlError(
          409,
          'Manual simulation step rejected: this instance is not the active simulator leader.',
        );
      }
      const renewed = await this.renewLeadership();
      if (!renewed || this.leadershipState !== 'LEADER' || this.localFencingToken === null) {
        throw new SimulatorControlError(
          409,
          'Manual simulation step rejected: simulator leadership lease expired or transferred.',
        );
      }
    }

    if (this.inFlight) {
      throw new SimulatorControlError(409, 'Simulation step already in progress.');
    }

    const expectedToken = distributed ? (this.localFencingToken ?? undefined) : undefined;
    const stepCapture: { ball: BallEvent | null } = { ball: null };
    const run = (async () => {
      if (distributed) {
        const claimed = await this.ensureMongoClaimed();
        if (!claimed) {
          throw new SimulatorControlError(
            409,
            'Manual simulation step rejected: newer simulator leader active in MongoDB.',
          );
        }
      }

      const updatedMatch = await runDemoSimulationStep(getDemoMaxOvers(), {
        skipReconcile: !this.needsReconcile,
        ...(expectedToken !== undefined ? { expectedFencingToken: expectedToken } : {}),
        onBallPersisted: (ball) => {
          stepCapture.ball = ball;
          this.emitBallPersisted(ball);
        },
        onMatchEvent: (event) => this.emitMatchEvent(event),
      });
      this.needsReconcile = false;
      this.consecutiveFailures = 0;
      this.nextAllowedTickAt = 0;
      this.lastFailureReason = null;
      const recordedBall = stepCapture.ball;
      this.recordAdminEvent(
        'step',
        recordedBall
          ? `Simulated delivery #${recordedBall.seq} (${updatedMatch.runs}/${updatedMatch.wickets} in ${updatedMatch.overs} ov)`
          : `Simulated lifecycle transition (${updatedMatch.status})`,
        recordedBall?.seq ?? updatedMatch.lastSeq,
      );
    })();

    this.inFlight = run.finally(() => {
      this.inFlight = null;
    });

    try {
      await this.inFlight;
    } catch (error) {
      if (error instanceof StaleLeaderError) {
        const inspected = distributed
          ? await this.leaseManager.inspect(DEMO_MATCH_ID).catch(() => null)
          : null;
        this.revokeLocalLeadership(
          'FOLLOWER',
          error.message,
          inspected?.ownerId ?? null,
          inspected?.fencingToken ?? this.observedFencingToken,
        );
        throw new SimulatorControlError(
          409,
          'Manual simulation step rejected: stale simulator leadership token.',
        );
      }
      throw error;
    }

    const { getMatchScoreboard } = await import('./scoreboard.js');
    const detail = await getMatchScoreboard(DEMO_MATCH_ID);
    if (!detail) {
      throw new SimulatorControlError(404, 'Match not found');
    }
    return {
      match: detail.match,
      ball: stepCapture.ball,
      simulatorState: this.getLifecycleState(),
    };
  }

  canSimulateLocally(): boolean {
    if (!isDatabaseConnected()) return false;
    if (this.inFlight !== null) return false;
    if (!this.isDistributedMode()) return true;
    return (
      this.redis.isConnected() &&
      this.leadershipState === 'LEADER' &&
      this.localFencingToken !== null
    );
  }

  getDistributedStatus(): DistributedLeadershipStatus {
    return {
      instanceId: this.instanceId,
      leadershipState: this.leadershipState,
      leaseOwner: this.leaseOwner,
      fencingToken: this.localFencingToken ?? this.observedFencingToken,
      leaseExpiresAt:
        this.leaseExpiresAtMs !== null ? new Date(this.leaseExpiresAtMs).toISOString() : null,
      lastLeaseRenewalAt:
        this.lastLeaseRenewalAtMs !== null
          ? new Date(this.lastLeaseRenewalAtMs).toISOString()
          : null,
      canSimulateLocally: this.canSimulateLocally(),
      lastFailureReason: this.lastFailureReason,
      leadershipHistory: [...this.leadershipHistory],
    };
  }

  async refreshDistributedStatus(): Promise<DistributedLeadershipStatus> {
    if (this.isDistributedMode() && this.redis.isConnected() && this.leadershipState !== 'LEADER') {
      const inspected = await this.leaseManager.inspect(DEMO_MATCH_ID).catch(() => null);
      if (inspected) {
        this.leaseOwner = inspected.ownerId;
        this.observedFencingToken = inspected.fencingToken ?? this.observedFencingToken;
        this.leaseExpiresAtMs =
          inspected.ttlMs > 0 ? this.nowFn() + inspected.ttlMs : null;
      }
    }
    return this.getDistributedStatus();
  }

  isRunning(): boolean {
    return (
      this.timer !== null &&
      !this.stopped &&
      !this.manualPaused &&
      this.state === 'running' &&
      (!this.isDistributedMode() || this.leadershipState === 'LEADER')
    );
  }

  getState(): SimulatorState {
    return this.state;
  }

  getLifecycleState(): AdminSimulationLifecycle {
    if (this.stopped || this.state === 'stopped' || this.state === 'idle') {
      return 'STOPPED';
    }
    if (
      this.manualPaused ||
      this.state === 'paused' ||
      this.state === 'paused_db_outage' ||
      this.leadershipState === 'PAUSED_REDIS_UNAVAILABLE'
    ) {
      return 'PAUSED';
    }
    return 'RUNNING';
  }

  getIntervalMs(): number {
    return this.intervalMs;
  }

  isStepInFlight(): boolean {
    return this.inFlight !== null;
  }

  getRecentEvents(): AdminSimulationEvent[] {
    return [...this.recentEvents];
  }
}

export const matchSimulator = new MatchSimulatorService();

export { formatOvers };
