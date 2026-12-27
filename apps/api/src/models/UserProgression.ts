import mongoose, { Schema, type Document, type Model, type Types } from 'mongoose';
import type { FanDnaIdentity, FanDnaView } from '@krikbuzz/shared';

export interface UserProgressionFields {
  userId: Types.ObjectId;
  identity: FanDnaIdentity;
  explanation: string;
  totalPredictions: number;
  settledPredictions: number;
  exactPredictions: number;
  adjacentPredictions: number;
  accuracyPercent: number;
  exactRatePercent: number;
  highRiskRatePercent: number;
  clutchAccuracyPercent: number;
  currentStreak: number;
  bestStreak: number;
  updatedAt: Date;
}

export type UserProgressionDocument = Document & UserProgressionFields;

const userProgressionSchema = new Schema<UserProgressionFields>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    identity: {
      type: String,
      enum: ['Rookie', 'Oracle', 'Risk Taker', 'Specialist', 'Clutch King'],
      default: 'Rookie',
      required: true,
    },
    explanation: {
      type: String,
      default: 'Complete at least 3 settled predictions (0/3) to unlock your Fan DNA identity.',
      required: true,
    },
    totalPredictions: { type: Number, default: 0, min: 0 },
    settledPredictions: { type: Number, default: 0, min: 0 },
    exactPredictions: { type: Number, default: 0, min: 0 },
    adjacentPredictions: { type: Number, default: 0, min: 0 },
    accuracyPercent: { type: Number, default: 0, min: 0, max: 100 },
    exactRatePercent: { type: Number, default: 0, min: 0, max: 100 },
    highRiskRatePercent: { type: Number, default: 0, min: 0, max: 100 },
    clutchAccuracyPercent: { type: Number, default: 0, min: 0, max: 100 },
    currentStreak: { type: Number, default: 0, min: 0 },
    bestStreak: { type: Number, default: 0, min: 0 },
  },
  {
    timestamps: true,
  },
);

userProgressionSchema.index({ userId: 1 }, { unique: true });

export const UserProgressionModel: Model<UserProgressionFields> =
  (mongoose.models.UserProgression as Model<UserProgressionFields> | undefined) ??
  mongoose.model<UserProgressionFields>(
    'UserProgression',
    userProgressionSchema,
    'userProgressions',
  );

export function serializeFanDna(doc: UserProgressionFields): FanDnaView {
  return {
    identity: doc.identity,
    explanation: doc.explanation,
    totalPredictions: doc.totalPredictions,
    settledPredictions: doc.settledPredictions,
    exactPredictions: doc.exactPredictions,
    adjacentPredictions: doc.adjacentPredictions,
    accuracyPercent: doc.accuracyPercent,
    exactRatePercent: doc.exactRatePercent,
    highRiskRatePercent: doc.highRiskRatePercent,
    clutchAccuracyPercent: doc.clutchAccuracyPercent,
    currentStreak: doc.currentStreak,
    bestStreak: doc.bestStreak,
    updatedAt: new Date(doc.updatedAt).toISOString(),
  };
}
