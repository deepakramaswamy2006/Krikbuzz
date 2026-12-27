import mongoose, { Schema, type Document, type Model } from 'mongoose';

export type AiFeature = 'commentary' | 'ask' | 'moderation' | 'crowd_explanation';

export interface AiLogFields {
  feature: AiFeature;
  matchId: string;
  provider: 'groq' | 'fallback';
  status: 'success' | 'timeout' | 'error' | 'blocked';
  latencyMs: number;
  seq?: number;
  createdAt: Date;
}

export type AiLogDocument = Document & AiLogFields;

const aiLogSchema = new Schema<AiLogFields>(
  {
    feature: {
      type: String,
      enum: ['commentary', 'ask', 'moderation', 'crowd_explanation'],
      required: true,
    },
    matchId: { type: String, required: true, trim: true },
    provider: {
      type: String,
      enum: ['groq', 'fallback'],
      required: true,
    },
    status: {
      type: String,
      enum: ['success', 'timeout', 'error', 'blocked'],
      required: true,
    },
    latencyMs: { type: Number, required: true, min: 0 },
    seq: { type: Number, min: 1 },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
  },
);

aiLogSchema.index({ feature: 1, createdAt: -1 });

export const AiLogModel: Model<AiLogFields> =
  (mongoose.models.AiLog as Model<AiLogFields> | undefined) ??
  mongoose.model<AiLogFields>('AiLog', aiLogSchema, 'aiLogs');
