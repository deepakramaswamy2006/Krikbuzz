import mongoose, { Schema, type Document, type Model } from 'mongoose';
import type { PredictionBucket, PredictionStatus } from '@krikbuzz/shared';

export interface OverPredictionStateFields {
  matchId: string;
  simulationCycle: number;
  innings: 1 | 2;
  over: number;
  status: PredictionStatus;
  actualRuns: number | null;
  actualBucket: PredictionBucket | null;
  lockedAt: Date | null;
  settledAt: Date | null;
  settledCount: number;
}

export type OverPredictionStateDocument = Document & OverPredictionStateFields;

const overPredictionStateSchema = new Schema<OverPredictionStateFields>(
  {
    matchId: { type: String, required: true, trim: true },
    simulationCycle: { type: Number, required: true, min: 1 },
    innings: { type: Number, enum: [1, 2], required: true },
    over: { type: Number, required: true, min: 0 },
    status: {
      type: String,
      enum: ['OPEN', 'LOCKED', 'SETTLED'],
      default: 'OPEN',
      required: true,
    },
    actualRuns: { type: Number, default: null },
    actualBucket: {
      type: String,
      enum: ['0-5', '6-10', '11+', null],
      default: null,
    },
    lockedAt: { type: Date, default: null },
    settledAt: { type: Date, default: null },
    settledCount: { type: Number, default: 0, min: 0 },
  },
  {
    timestamps: true,
  },
);

overPredictionStateSchema.index(
  { matchId: 1, simulationCycle: 1, innings: 1, over: 1 },
  { unique: true },
);

export const OverPredictionStateModel: Model<OverPredictionStateFields> =
  (mongoose.models.OverPredictionState as Model<OverPredictionStateFields> | undefined) ??
  mongoose.model<OverPredictionStateFields>(
    'OverPredictionState',
    overPredictionStateSchema,
    'overPredictionStates',
  );
