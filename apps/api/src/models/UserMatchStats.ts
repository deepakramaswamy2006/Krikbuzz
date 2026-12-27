import mongoose, { Schema, type Document, type Model, type Types } from 'mongoose';

export interface UserMatchStatsFields {
  matchId: string;
  userId: Types.ObjectId;
  totalPoints: number;
  correctPredictions: number;
  totalPredictions: number;
  settledPredictions: number;
  updatedAt: Date;
}

export type UserMatchStatsDocument = Document & UserMatchStatsFields;

const userMatchStatsSchema = new Schema<UserMatchStatsFields>(
  {
    matchId: { type: String, required: true, trim: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    totalPoints: { type: Number, default: 0, min: 0, required: true },
    correctPredictions: { type: Number, default: 0, min: 0, required: true },
    totalPredictions: { type: Number, default: 0, min: 0, required: true },
    settledPredictions: { type: Number, default: 0, min: 0, required: true },
  },
  {
    timestamps: true,
  },
);

userMatchStatsSchema.index({ matchId: 1, userId: 1 }, { unique: true });
userMatchStatsSchema.index({
  matchId: 1,
  totalPoints: -1,
  correctPredictions: -1,
  totalPredictions: -1,
  userId: 1,
});

export const UserMatchStatsModel: Model<UserMatchStatsFields> =
  (mongoose.models.UserMatchStats as Model<UserMatchStatsFields> | undefined) ??
  mongoose.model<UserMatchStatsFields>(
    'UserMatchStats',
    userMatchStatsSchema,
    'userMatchStats',
  );
