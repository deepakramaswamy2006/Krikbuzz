import mongoose, { Schema, type Document, type Model, type Types } from 'mongoose';
import type { ChatMessageView } from '@krikbuzz/shared';

export interface ChatMessageFields {
  matchId: string;
  userId: Types.ObjectId;
  userName: string;
  text: string;
  moderationStatus: 'accepted';
  moderationProvider: 'groq' | 'fallback';
  clientRequestId?: string;
  likes: number;
  createdAt: Date;
}

export type ChatMessageDocument = Document & ChatMessageFields;

const chatMessageSchema = new Schema<ChatMessageFields>(
  {
    matchId: { type: String, required: true, trim: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    userName: { type: String, required: true, trim: true },
    text: { type: String, required: true, trim: true, maxlength: 280 },
    moderationStatus: {
      type: String,
      enum: ['accepted'],
      default: 'accepted',
      required: true,
    },
    moderationProvider: {
      type: String,
      enum: ['groq', 'fallback'],
      required: true,
    },
    clientRequestId: { type: String, trim: true },
    likes: { type: Number, default: 0, min: 0 },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
  },
);

chatMessageSchema.index({ matchId: 1, createdAt: -1 });
chatMessageSchema.index(
  { matchId: 1, userId: 1, clientRequestId: 1 },
  {
    unique: true,
    partialFilterExpression: { clientRequestId: { $type: 'string' } },
  },
);

export const ChatMessageModel: Model<ChatMessageFields> =
  (mongoose.models.ChatMessage as Model<ChatMessageFields> | undefined) ??
  mongoose.model<ChatMessageFields>('ChatMessage', chatMessageSchema, 'chatMessages');

export function serializeChatMessage(
  doc: ChatMessageFields & { _id: unknown },
): ChatMessageView {
  const cleanName = doc.userName.trim() || 'Fan';
  return {
    id: String(doc._id),
    matchId: doc.matchId,
    userId: String(doc.userId),
    userName: cleanName,
    initials: cleanName.slice(0, 2).toUpperCase(),
    text: doc.text,
    likes: doc.likes ?? 0,
    createdAt: new Date(doc.createdAt).toISOString(),
  };
}
