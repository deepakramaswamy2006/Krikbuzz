import mongoose, { Schema, type Document, type Model } from 'mongoose';
import type { PublicUser, UserProfile, UserRole } from '@krikbuzz/shared';

export interface UserFields {
  name: string;
  email: string;
  passwordHash: string;
  role: UserRole;
  avatarUrl?: string;
  favouriteTeam?: string;
  xp: number;
  level: number;
  createdAt: Date;
  updatedAt: Date;
}

export type UserDocument = Document & UserFields;

const userSchema = new Schema<UserFields>(
  {
    name: {
      type: String,
      required: [true, 'Name is required.'],
      trim: true,
      minlength: [2, 'Name must be at least 2 characters.'],
      maxlength: [40, 'Name must be 40 characters or fewer.'],
    },
    email: {
      type: String,
      required: [true, 'Email is required.'],
      lowercase: true,
      trim: true,
      match: [/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Enter a valid email address.'],
    },
    passwordHash: {
      type: String,
      required: [true, 'Password hash is required.'],
      select: false,
    },
    role: {
      type: String,
      enum: ['fan', 'admin'],
      default: 'fan',
      required: true,
    },
    avatarUrl: {
      type: String,
      trim: true,
    },
    favouriteTeam: {
      type: String,
      trim: true,
      maxlength: [60, 'Favourite team must be 60 characters or fewer.'],
    },
    xp: {
      type: Number,
      default: 0,
      min: [0, 'XP cannot be negative.'],
      required: true,
    },
    level: {
      type: Number,
      default: 1,
      min: [1, 'Level must be at least 1.'],
      required: true,
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform(_doc, ret: Record<string, unknown>) {
        ret.id = String(ret._id);
        delete ret._id;
        delete ret.__v;
        delete ret.passwordHash;
        return ret;
      },
    },
    toObject: {
      transform(_doc, ret: Record<string, unknown>) {
        ret.id = String(ret._id);
        delete ret._id;
        delete ret.__v;
        delete ret.passwordHash;
        return ret;
      },
    },
  },
);

userSchema.index({ email: 1 }, { unique: true });

export const UserModel: Model<UserFields> =
  (mongoose.models.User as Model<UserFields> | undefined) ??
  mongoose.model<UserFields>('User', userSchema);

type SerializableUser = {
  _id: unknown;
  id?: string;
  name: string;
  email: string;
  role: UserRole;
  avatarUrl?: string;
  favouriteTeam?: string;
  xp: number;
  level: number;
};

export function serializePublicUser(user: SerializableUser): PublicUser {
  return {
    id: user.id ?? String(user._id),
    name: user.name,
    email: user.email,
    role: user.role,
  };
}

export function serializeUserProfile(user: SerializableUser): UserProfile {
  return {
    id: user.id ?? String(user._id),
    name: user.name,
    email: user.email,
    role: user.role,
    ...(user.avatarUrl ? { avatarUrl: user.avatarUrl } : {}),
    ...(user.favouriteTeam ? { favouriteTeam: user.favouriteTeam } : {}),
    xp: user.xp,
    level: user.level,
  };
}

export function isDuplicateKeyError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { code?: unknown; cause?: { code?: unknown } };
  return candidate.code === 11000 || candidate.cause?.code === 11000;
}
