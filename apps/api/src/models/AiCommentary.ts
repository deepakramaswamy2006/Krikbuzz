import mongoose, { Schema, type Document, type Model } from 'mongoose';
import type { BallCommentaryView } from '@krikbuzz/shared';

export interface AiCommentaryFields {
  matchId: string;
  seq: number;
  simulationCycle: number;
  innings: 1 | 2;
  over: number;
  ball: number;
  commentary: string;
  source: 'groq' | 'fallback';
  createdAt: Date;
}

export type AiCommentaryDocument = Document & AiCommentaryFields;

const aiCommentarySchema = new Schema<AiCommentaryFields>(
  {
    matchId: { type: String, required: true, trim: true },
    seq: { type: Number, required: true, min: 1 },
    simulationCycle: { type: Number, required: true, min: 1 },
    innings: { type: Number, enum: [1, 2], required: true },
    over: { type: Number, required: true, min: 0 },
    ball: { type: Number, required: true, min: 1 },
    commentary: { type: String, required: true, trim: true, maxlength: 280 },
    source: {
      type: String,
      enum: ['groq', 'fallback'],
      required: true,
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
  },
);

aiCommentarySchema.index({ matchId: 1, seq: 1 }, { unique: true });
aiCommentarySchema.index({ matchId: 1, simulationCycle: 1, seq: -1 });

export const AiCommentaryModel: Model<AiCommentaryFields> =
  (mongoose.models.AiCommentary as Model<AiCommentaryFields> | undefined) ??
  mongoose.model<AiCommentaryFields>('AiCommentary', aiCommentarySchema, 'aiCommentaries');

export function serializeCommentary(
  doc: AiCommentaryFields & { _id: unknown },
): BallCommentaryView {
  return {
    id: String(doc._id),
    matchId: doc.matchId,
    seq: doc.seq,
    simulationCycle: doc.simulationCycle,
    innings: doc.innings,
    over: doc.over,
    ball: doc.ball,
    commentary: doc.commentary,
    source: doc.source,
    createdAt: new Date(doc.createdAt).toISOString(),
  };
}
