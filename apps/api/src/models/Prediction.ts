import mongoose, { Schema, type Document, type Model, type Types } from 'mongoose';
import type {
  PredictionBucket,
  PredictionRecord,
  PredictionStatus,
} from '@krikbuzz/shared';

export interface PredictionFields {
  matchId: string;
  simulationCycle: number;
  userId: Types.ObjectId;
  innings: 1 | 2;
  over: number;
  bucket: PredictionBucket;
  status: PredictionStatus;
  actualRuns: number | null;
  pointsAwarded: number | null;
  lockedAt: Date | null;
  settledAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export type PredictionDocument = Document & PredictionFields;

const predictionSchema = new Schema<PredictionFields>(
  {
    matchId: { type: String, required: true, trim: true },
    simulationCycle: { type: Number, required: true, min: 1 },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    innings: { type: Number, enum: [1, 2], required: true },
    over: { type: Number, required: true, min: 0 },
    bucket: {
      type: String,
      enum: ['0-5', '6-10', '11+'],
      required: true,
    },
    status: {
      type: String,
      enum: ['OPEN', 'LOCKED', 'SETTLED'],
      default: 'OPEN',
      required: true,
    },
    actualRuns: { type: Number, default: null },
    pointsAwarded: { type: Number, default: null },
    lockedAt: { type: Date, default: null },
    settledAt: { type: Date, default: null },
  },
  {
    timestamps: true,
  },
);

predictionSchema.index(
  { matchId: 1, simulationCycle: 1, userId: 1, innings: 1, over: 1 },
  { unique: true },
);
predictionSchema.index({ matchId: 1, simulationCycle: 1, innings: 1, over: 1, status: 1 });
predictionSchema.index({ matchId: 1, userId: 1, createdAt: -1 });

export const PredictionModel: Model<PredictionFields> =
  (mongoose.models.Prediction as Model<PredictionFields> | undefined) ??
  mongoose.model<PredictionFields>('Prediction', predictionSchema);

export function serializePrediction(
  doc: PredictionFields & { _id: unknown },
): PredictionRecord {
  return {
    id: String(doc._id),
    matchId: doc.matchId,
    simulationCycle: doc.simulationCycle,
    innings: doc.innings,
    over: doc.over,
    bucket: doc.bucket,
    status: doc.status,
    actualRuns: doc.actualRuns ?? null,
    pointsAwarded: doc.pointsAwarded ?? null,
    createdAt: new Date(doc.createdAt).toISOString(),
    lockedAt: doc.lockedAt ? new Date(doc.lockedAt).toISOString() : null,
    settledAt: doc.settledAt ? new Date(doc.settledAt).toISOString() : null,
  };
}
