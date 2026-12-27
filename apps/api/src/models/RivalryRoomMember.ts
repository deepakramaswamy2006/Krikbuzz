import mongoose, { Schema, type Document, type Model, type Types } from 'mongoose';

export interface RivalryRoomMemberFields {
  roomId: Types.ObjectId;
  userId: Types.ObjectId;
  role: 'owner' | 'member';
  joinedAt: Date;
}

export type RivalryRoomMemberDocument = Document & RivalryRoomMemberFields;

const rivalryRoomMemberSchema = new Schema<RivalryRoomMemberFields>(
  {
    roomId: { type: Schema.Types.ObjectId, ref: 'RivalryRoom', required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    role: {
      type: String,
      enum: ['owner', 'member'],
      default: 'member',
      required: true,
    },
    joinedAt: { type: Date, default: () => new Date(), required: true },
  },
  {
    timestamps: false,
  },
);

rivalryRoomMemberSchema.index({ roomId: 1, userId: 1 }, { unique: true });
rivalryRoomMemberSchema.index({ userId: 1, joinedAt: -1 });

export const RivalryRoomMemberModel: Model<RivalryRoomMemberFields> =
  (mongoose.models.RivalryRoomMember as Model<RivalryRoomMemberFields> | undefined) ??
  mongoose.model<RivalryRoomMemberFields>(
    'RivalryRoomMember',
    rivalryRoomMemberSchema,
    'rivalryRoomMembers',
  );
