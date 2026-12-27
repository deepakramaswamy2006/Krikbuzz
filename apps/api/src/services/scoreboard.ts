import type { BallEvent, MatchDetail, MatchDetailResponse } from '@krikbuzz/shared';
import { BallModel, serializeBall, type BallFields } from '../models/Ball.js';
import { MatchModel, serializeMatchDetail, type MatchFields } from '../models/Match.js';
import { calculateRunRate, formatOvers } from '../engine/scoring.js';

export const DEFAULT_RECENT_BALLS_LIMIT = 12;
export const DEFAULT_BALLS_PAGE_LIMIT = 100;
export const MAX_BALLS_PAGE_LIMIT = 200;

export interface ComputedInningsSummary {
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
}

/**
 * Derives innings totals directly from persisted ball records so scoreboard
 * calculations can always be audited or reconciled against ball history.
 */
export function computeInningsFromBalls(balls: readonly Pick<
  BallFields,
  'runs' | 'isLegal' | 'isWicket'
>[]): ComputedInningsSummary {
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;

  for (const delivery of balls) {
    runs += delivery.runs;
    if (delivery.isLegal) legalBalls += 1;
    if (delivery.isWicket) wickets += 1;
  }

  return {
    runs,
    wickets: Math.min(10, wickets),
    legalBalls,
    overs: formatOvers(legalBalls),
    runRate: calculateRunRate(runs, legalBalls),
  };
}

export async function listMatches(): Promise<MatchDetail[]> {
  const docs = await MatchModel.find({})
    .sort({ updatedAt: -1 })
    .lean<MatchFields[]>();

  // Ensure demo match always leads the list
  docs.sort((a, b) => {
    if (a.matchId === 'demo') return -1;
    if (b.matchId === 'demo') return 1;
    return 0;
  });

  return docs.map((doc) => serializeMatchDetail(doc, formatOvers));
}

export async function getMatchScoreboard(
  matchId: string,
  recentLimit = DEFAULT_RECENT_BALLS_LIMIT,
): Promise<MatchDetailResponse | null> {
  const match = await MatchModel.findOne({ matchId }).lean<MatchFields | null>();
  if (!match) return null;

  // Uses compound index { matchId: 1, simulationCycle: 1, seq: -1 } with bounded limit
  const recentDocs = await BallModel.find({
    matchId,
    simulationCycle: match.simulationCycle,
  })
    .sort({ seq: -1 })
    .limit(recentLimit)
    .lean<BallFields[]>();

  const recentBalls = recentDocs.reverse().map(serializeBall);

  return {
    match: serializeMatchDetail(match, formatOvers),
    recentBalls,
  };
}

export async function getMatchBallsSince(params: {
  matchId: string;
  since: number;
  limit: number;
}): Promise<{ exists: boolean; balls: BallEvent[] }> {
  const exists = await MatchModel.exists({ matchId: params.matchId });
  if (!exists) {
    return { exists: false, balls: [] };
  }

  // Uses unique index { matchId: 1, seq: 1 } for ordered range replay
  const docs = await BallModel.find({
    matchId: params.matchId,
    seq: { $gt: params.since },
  })
    .sort({ seq: 1 })
    .limit(params.limit)
    .lean<BallFields[]>();

  return {
    exists: true,
    balls: docs.map(serializeBall),
  };
}
