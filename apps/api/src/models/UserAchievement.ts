import mongoose, { Schema, type Document, type Model, type Types } from 'mongoose';
import type { AchievementCode } from '@krikbuzz/shared';

export interface UserAchievementFields {
  userId: Types.ObjectId;
  code: AchievementCode;
  unlockedAt: Date;
}

export type UserAchievementDocument = Document & UserAchievementFields;

const userAchievementSchema = new Schema<UserAchievementFields>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    code: {
      type: String,
      enum: [
        'FIRST_PREDICTION',
        'PERFECT_CALL',
        'FIVE_PREDICTIONS',
        'PREDICTION_STREAK',
        'OVER_SPECIALIST',
        'RIVALRY_WINNER',
        'COMEBACK_KING',
      ],
      required: true,
    },
    unlockedAt: { type: Date, default: () => new Date(), required: true },
  },
  {
    timestamps: false,
  },
);

userAchievementSchema.index({ userId: 1, code: 1 }, { unique: true });
userAchievementSchema.index({ userId: 1, unlockedAt: -1 });

export const UserAchievementModel: Model<UserAchievementFields> =
  (mongoose.models.UserAchievement as Model<UserAchievementFields> | undefined) ??
  mongoose.model<UserAchievementFields>(
    'UserAchievement',
    userAchievementSchema,
    'userAchievements',
  );
