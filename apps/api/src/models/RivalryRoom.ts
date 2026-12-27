import mongoose, { Schema, type Document, type Model, type Types } from 'mongoose';

export interface RivalryRoomFields {
  name: string;
  matchId: string;
  inviteCode: string;
  ownerId: Types.ObjectId;
  memberCount: number;
  createdAt: Date;
  updatedAt: Date;
}

export type RivalryRoomDocument = Document & RivalryRoomFields;

const rivalryRoomSchema = new Schema<RivalryRoomFields>(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 3,
      maxlength: 40,
    },
    matchId: {
      type: String,
      required: true,
      trim: true,
      default: 'demo',
    },
    inviteCode: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
    },
    ownerId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    memberCount: {
      type: Number,
      default: 1,
      min: 0,
      required: true,
    },
  },
  {
    timestamps: true,
  },
);

rivalryRoomSchema.index({ inviteCode: 1 }, { unique: true });
rivalryRoomSchema.index({ matchId: 1, createdAt: -1 });

export const RivalryRoomModel: Model<RivalryRoomFields> =
  (mongoose.models.RivalryRoom as Model<RivalryRoomFields> | undefined) ??
  mongoose.model<RivalryRoomFields>('RivalryRoom', rivalryRoomSchema, 'rivalryRooms');
