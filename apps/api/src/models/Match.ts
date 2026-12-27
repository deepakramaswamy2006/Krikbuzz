import mongoose, { Schema, type Document, type Model } from 'mongoose';
import type {
  BatterScore,
  BowlerScore,
  InningsSummary,
  MatchDetail,
  MatchStatus,
  TeamInfo,
} from '@krikbuzz/shared';

export interface BowlerInternalStats {
  name: string;
  legalBalls: number;
  runsConceded: number;
  wickets: number;
}

export interface MatchFields {
  matchId: string;
  title: string;
  status: MatchStatus;
  format: string;
  venue: string;
  maxOvers: number;
  team1: TeamInfo;
  team2: TeamInfo;
  currentInnings: 1 | 2;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  target: number | null;
  inningsHistory: InningsSummary[];
  currentBatters: BatterScore[];
  nextBatterIndex: number;
  bowlerStats: BowlerInternalStats[];
  currentBowlerName: string | null;
  simulationCycle: number;
  lastSeq: number;
  fencingToken?: number;
  leaderInstanceId?: string | null;
  breakTicksRemaining: number;
  startedAt: Date;
  updatedAt: Date;
}

export type MatchDocument = Document & MatchFields;

const teamInfoSchema = new Schema<TeamInfo>(
  {
    name: { type: String, required: true, trim: true },
    shortName: { type: String, required: true, trim: true },
  },
  { _id: false },
);

const inningsSummarySchema = new Schema<InningsSummary>(
  {
    innings: { type: Number, enum: [1, 2], required: true },
    battingTeam: { type: String, required: true },
    bowlingTeam: { type: String, required: true },
    runs: { type: Number, required: true, min: 0 },
    wickets: { type: Number, required: true, min: 0, max: 10 },
    legalBalls: { type: Number, required: true, min: 0 },
    overs: { type: String, required: true },
    runRate: { type: Number, required: true, min: 0 },
  },
  { _id: false },
);

const batterScoreSchema = new Schema<BatterScore>(
  {
    name: { type: String, required: true },
    runs: { type: Number, required: true, min: 0 },
    balls: { type: Number, required: true, min: 0 },
    fours: { type: Number, required: true, min: 0 },
    sixes: { type: Number, required: true, min: 0 },
    onStrike: { type: Boolean, required: true },
  },
  { _id: false },
);

const bowlerInternalSchema = new Schema<BowlerInternalStats>(
  {
    name: { type: String, required: true },
    legalBalls: { type: Number, required: true, min: 0 },
    runsConceded: { type: Number, required: true, min: 0 },
    wickets: { type: Number, required: true, min: 0 },
  },
  { _id: false },
);

const matchSchema = new Schema<MatchFields>(
  {
    matchId: { type: String, required: true, trim: true },
    title: { type: String, required: true, trim: true },
    status: {
      type: String,
      enum: ['INNINGS_1', 'INNINGS_BREAK', 'INNINGS_2', 'COMPLETE'],
      default: 'INNINGS_1',
      required: true,
    },
    format: { type: String, required: true, default: 'T20' },
    venue: { type: String, required: true },
    maxOvers: { type: Number, required: true, min: 1, max: 50, default: 20 },
    team1: { type: teamInfoSchema, required: true },
    team2: { type: teamInfoSchema, required: true },
    currentInnings: { type: Number, enum: [1, 2], default: 1, required: true },
    battingTeam: { type: String, required: true },
    bowlingTeam: { type: String, required: true },
    runs: { type: Number, default: 0, min: 0, required: true },
    wickets: { type: Number, default: 0, min: 0, max: 10, required: true },
    legalBalls: { type: Number, default: 0, min: 0, required: true },
    overs: { type: String, default: '0.0', required: true },
    runRate: { type: Number, default: 0, min: 0, required: true },
    target: { type: Number, default: null },
    inningsHistory: { type: [inningsSummarySchema], default: [] },
    currentBatters: { type: [batterScoreSchema], default: [] },
    nextBatterIndex: { type: Number, default: 2, min: 0 },
    bowlerStats: { type: [bowlerInternalSchema], default: [] },
    currentBowlerName: { type: String, default: null },
    simulationCycle: { type: Number, default: 1, min: 1, required: true },
    lastSeq: { type: Number, default: 0, min: 0, required: true },
    fencingToken: { type: Number, default: 0, min: 0 },
    leaderInstanceId: { type: String, default: null },
    breakTicksRemaining: { type: Number, default: 0, min: 0, required: true },
    startedAt: { type: Date, default: () => new Date(), required: true },
  },
  {
    timestamps: true,
  },
);

matchSchema.index({ matchId: 1 }, { unique: true });
matchSchema.index({ status: 1, updatedAt: -1 });

export const MatchModel: Model<MatchFields> =
  (mongoose.models.Match as Model<MatchFields> | undefined) ??
  mongoose.model<MatchFields>('Match', matchSchema);

export function formatMatchBowler(
  bowlerStats: BowlerInternalStats[],
  currentBowlerName: string | null,
  formatOversFn: (legalBalls: number) => string,
): BowlerScore | null {
  if (!currentBowlerName) return null;
  const found = bowlerStats.find((b) => b.name === currentBowlerName);
  if (!found) {
    return {
      name: currentBowlerName,
      legalBalls: 0,
      overs: '0.0',
      runsConceded: 0,
      wickets: 0,
    };
  }
  return {
    name: found.name,
    legalBalls: found.legalBalls,
    overs: formatOversFn(found.legalBalls),
    runsConceded: found.runsConceded,
    wickets: found.wickets,
  };
}

export function serializeMatchDetail(
  match: MatchFields,
  formatOversFn: (legalBalls: number) => string,
): MatchDetail {
  return {
    matchId: match.matchId,
    title: match.title,
    status: match.status,
    format: match.format,
    venue: match.venue,
    maxOvers: match.maxOvers,
    team1: { name: match.team1.name, shortName: match.team1.shortName },
    team2: { name: match.team2.name, shortName: match.team2.shortName },
    currentInnings: match.currentInnings,
    battingTeam: match.battingTeam,
    bowlingTeam: match.bowlingTeam,
    runs: match.runs,
    wickets: match.wickets,
    legalBalls: match.legalBalls,
    overs: match.overs,
    runRate: match.runRate,
    target: match.target ?? null,
    inningsHistory: match.inningsHistory.map((item) => ({
      innings: item.innings,
      battingTeam: item.battingTeam,
      bowlingTeam: item.bowlingTeam,
      runs: item.runs,
      wickets: item.wickets,
      legalBalls: item.legalBalls,
      overs: item.overs,
      runRate: item.runRate,
    })),
    currentBatters: match.currentBatters.map((b) => ({
      name: b.name,
      runs: b.runs,
      balls: b.balls,
      fours: b.fours,
      sixes: b.sixes,
      onStrike: b.onStrike,
    })),
    currentBowler: formatMatchBowler(
      match.bowlerStats ?? [],
      match.currentBowlerName ?? null,
      formatOversFn,
    ),
    simulationCycle: match.simulationCycle,
    lastSeq: match.lastSeq,
    startedAt: new Date(match.startedAt).toISOString(),
    updatedAt: new Date(match.updatedAt).toISOString(),
  };
}
