import type { AdminMatchStatus } from '@krikbuzz/shared';
import { isDatabaseConnected } from '../db/connection.js';
import { DEMO_MATCH_ID } from '../engine/simulatorGenerator.js';
import { MatchModel } from '../models/Match.js';
import { getGroqMetricsSnapshot } from './groqClient.js';
import { matchSimulator, SimulatorControlError } from './matchSimulator.js';
import { redisService } from './redis.js';
import { getMatchScoreboard } from './scoreboard.js';
import { matchHub } from '../ws/matchHub.js';

export async function assertControllableMatchExists(matchId: string): Promise<void> {
  if (!isDatabaseConnected()) {
    throw new SimulatorControlError(503, 'Database unavailable');
  }

  const exists = await MatchModel.exists({ matchId });
  if (!exists) {
    throw new SimulatorControlError(404, 'Match not found');
  }

  if (matchId !== DEMO_MATCH_ID) {
    throw new SimulatorControlError(
      400,
      'Live simulator operations are currently supported only on the demo match.',
    );
  }
}

export async function buildAdminMatchStatus(matchId: string): Promise<AdminMatchStatus | null> {
  if (!isDatabaseConnected()) {
    throw new SimulatorControlError(503, 'Database unavailable');
  }

  const detail = await getMatchScoreboard(matchId);
  if (!detail) {
    return null;
  }

  const aiMetrics = getGroqMetricsSnapshot();
  const redisStatus = redisService.getStatusSnapshot();
  const leadership = await matchSimulator.refreshDistributedStatus();
  const dbConnected = isDatabaseConnected();

  return {
    matchId: detail.match.matchId,
    title: detail.match.title,
    matchStatus: detail.match.status,
    currentInnings: detail.match.currentInnings,
    runs: detail.match.runs,
    wickets: detail.match.wickets,
    overs: detail.match.overs,
    runRate: detail.match.runRate,
    target: detail.match.target,
    simulationCycle: detail.match.simulationCycle,
    lastSeq: detail.match.lastSeq,
    simulatorState: matchSimulator.getLifecycleState(),
    internalSimulatorState: matchSimulator.getState(),
    intervalMs: matchSimulator.getIntervalMs(),
    inFlight: matchSimulator.isStepInFlight(),
    mongoConnected: dbConnected,
    mongoState: dbConnected ? 'connected' : 'disconnected',
    redisState: redisStatus.state,
    redisPubSubState: redisStatus.pubsub,
    instanceId: leadership.instanceId,
    leadershipState: leadership.leadershipState,
    leaseOwner: leadership.leaseOwner,
    fencingToken: leadership.fencingToken,
    leaseExpiresAt: leadership.leaseExpiresAt,
    lastLeaseRenewalAt: leadership.lastLeaseRenewalAt,
    canSimulateLocally: leadership.canSimulateLocally,
    lastFailureReason: leadership.lastFailureReason,
    leadershipHistory: leadership.leadershipHistory,
    wsSubscribers: matchHub.getSubscriberCount(matchId),
    aiCircuitState: aiMetrics.circuitState,
    aiCircuitReason: aiMetrics.circuitReason,
    aiCircuitCooldownRemainingMs: aiMetrics.circuitCooldownRemainingMs,
    recentEvents: matchSimulator.getRecentEvents(),
  };
}
