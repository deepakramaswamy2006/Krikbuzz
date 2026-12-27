import mongoose, { Schema, type Document, type Model } from 'mongoose';
import type { BallEvent, ExtraType, WicketType } from '@krikbuzz/shared';

export interface BallFields {
  matchId: string;
  seq: number;
  innings: 1 | 2;
  over: number;
  ball: number;
  battingTeam: string;
  bowlingTeam: string;
  batter: string;
  bowler: string;
  runs: number;
  batterRuns: number;
  extras: number;
  extraType: ExtraType;
  isLegal: boolean;
  isWicket: boolean;
  wicketType: WicketType;
  dismissedBatter?: string;
  commentaryInput: string;
  timestamp: Date;
  simulationCycle: number;
}

export type BallDocument = Document & BallFields;

const ballSchema = new Schema<BallFields>(
  {
    matchId: { type: String, required: true, trim: true },
    seq: { type: Number, required: true, min: 1 },
    innings: { type: Number, enum: [1, 2], required: true },
    over: { type: Number, required: true, min: 0 },
    ball: { type: Number, required: true, min: 1 },
    battingTeam: { type: String, required: true },
    bowlingTeam: { type: String, required: true },
    batter: { type: String, required: true },
    bowler: { type: String, required: true },
    runs: { type: Number, required: true, min: 0 },
    batterRuns: { type: Number, required: true, min: 0 },
    extras: { type: Number, required: true, min: 0 },
    extraType: {
      type: String,
      enum: ['none', 'wide', 'no-ball', 'bye', 'leg-bye'],
      default: 'none',
      required: true,
    },
    isLegal: { type: Boolean, required: true },
    isWicket: { type: Boolean, required: true, default: false },
    wicketType: {
      type: String,
      enum: ['none', 'bowled', 'caught', 'lbw', 'run-out', 'stumped', 'hit-wicket'],
      default: 'none',
      required: true,
    },
    dismissedBatter: { type: String, trim: true },
    commentaryInput: { type: String, required: true },
    timestamp: { type: Date, default: () => new Date(), required: true },
    simulationCycle: { type: Number, required: true, min: 1 },
  },
  {
    timestamps: false,
  },
);

ballSchema.index({ matchId: 1, seq: 1 }, { unique: true });
ballSchema.index({ matchId: 1, simulationCycle: 1, seq: -1 });

export const BallModel: Model<BallFields> =
  (mongoose.models.Ball as Model<BallFields> | undefined) ??
  mongoose.model<BallFields>('Ball', ballSchema);

export function serializeBall(ball: BallFields): BallEvent {
  return {
    matchId: ball.matchId,
    seq: ball.seq,
    innings: ball.innings,
    over: ball.over,
    ball: ball.ball,
    battingTeam: ball.battingTeam,
    bowlingTeam: ball.bowlingTeam,
    batter: ball.batter,
    bowler: ball.bowler,
    runs: ball.runs,
    batterRuns: ball.batterRuns,
    extras: ball.extras,
    extraType: ball.extraType,
    isLegal: ball.isLegal,
    isWicket: ball.isWicket,
    wicketType: ball.wicketType,
    ...(ball.dismissedBatter ? { dismissedBatter: ball.dismissedBatter } : {}),
    commentaryInput: ball.commentaryInput,
    timestamp: new Date(ball.timestamp).toISOString(),
    simulationCycle: ball.simulationCycle,
  };
}
