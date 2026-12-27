import mongoose, { Schema, type Document, type Model, type Types } from 'mongoose';
import type { XpTransactionReason, XpTransactionView } from '@krikbuzz/shared';

export interface XpTransactionFields {
  userId: Types.ObjectId;
  reason: XpTransactionReason;
  amount: number;
  referenceId: string;
  createdAt: Date;
}

export type XpTransactionDocument = Document & XpTransactionFields;

const xpTransactionSchema = new Schema<XpTransactionFields>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    reason: {
      type: String,
      enum: [
        'prediction_submitted',
        'prediction_exact',
        'prediction_adjacent',
        'daily_login',
        'rivalry_challenge',
      ],
      required: true,
    },
    amount: { type: Number, required: true, min: 1 },
    referenceId: { type: String, required: true, trim: true },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
  },
);

xpTransactionSchema.index({ userId: 1, referenceId: 1 }, { unique: true });
xpTransactionSchema.index({ userId: 1, createdAt: -1 });

export const XpTransactionModel: Model<XpTransactionFields> =
  (mongoose.models.XpTransaction as Model<XpTransactionFields> | undefined) ??
  mongoose.model<XpTransactionFields>(
    'XpTransaction',
    xpTransactionSchema,
    'xpTransactions',
  );

export function serializeXpTransaction(
  doc: XpTransactionFields & { _id: unknown },
): XpTransactionView {
  return {
    id: String(doc._id),
    reason: doc.reason,
    amount: doc.amount,
    referenceId: doc.referenceId,
    createdAt: new Date(doc.createdAt).toISOString(),
  };
}
