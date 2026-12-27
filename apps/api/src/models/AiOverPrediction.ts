import mongoose, { Schema, type Document, type Model } from 'mongoose';
import type { AiPredictionView, PredictionBucket } from '@krikbuzz/shared';

export interface AiOverPredictionFields {
  matchId: string;
  simulationCycle: number;
  innings: 1 | 2;
  over: number;
  bucket: PredictionBucket;
  reasoning: string;
  predictedAt: Date;
  actualRuns: number | null;
  actualBucket: PredictionBucket | null;
  pointsAwarded: number | null;
}

export type AiOverPredictionDocument = Document & AiOverPredictionFields;

const aiOverPredictionSchema = new Schema<AiOverPredictionFields>(
  {
    matchId: { type: String, required: true, trim: true },
    simulationCycle: { type: Number, required: true, min: 1 },
    innings: { type: Number, enum: [1, 2], required: true },
    over: { type: Number, required: true, min: 0 },
    bucket: {
      type: String,
      enum: ['0-5', '6-10', '11+'],
      required: true,
    },
    reasoning: { type: String, required: true },
    predictedAt: { type: Date, default: () => new Date(), required: true },
    actualRuns: { type: Number, default: null },
    actualBucket: {
      type: String,
      enum: ['0-5', '6-10', '11+', null],
      default: null,
    },
    pointsAwarded: { type: Number, default: null },
  },
  {
    timestamps: true,
  },
);

aiOverPredictionSchema.index(
  { matchId: 1, simulationCycle: 1, innings: 1, over: 1 },
  { unique: true },
);

export const AiOverPredictionModel: Model<AiOverPredictionFields> =
  (mongoose.models.AiOverPrediction as Model<AiOverPredictionFields> | undefined) ??
  mongoose.model<AiOverPredictionFields>(
    'AiOverPrediction',
    aiOverPredictionSchema,
    'aiOverPredictions',
  );

export function serializeAiPrediction(doc: AiOverPredictionFields): AiPredictionView {
  return {
    bucket: doc.bucket,
    reasoning: doc.reasoning,
    predictedAt: new Date(doc.predictedAt).toISOString(),
    actualRuns: doc.actualRuns ?? null,
    actualBucket: doc.actualBucket ?? null,
  };
}
