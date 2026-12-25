import mongoose from "mongoose";

const { Schema } = mongoose;

const paymentSchema = new Schema(
  {
    orderId: {
      type: Schema.Types.ObjectId,
      ref: "Order",
      required: true,
      unique: true,
    },
    transactionId: { type: String, required: true, unique: true, trim: true },
    amount: { type: Number, required: true, min: 0 },
    method: { type: String, required: true, trim: true },
    status: {
      type: String,
      enum: ["pending", "paid", "failed", "refunded"],
      default: "pending",
      index: true,
    },
    gatewayResponse: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: { createdAt: true, updatedAt: false }, collection: "payments" }
);

paymentSchema.index({ status: 1, createdAt: -1 });
paymentSchema.index({ method: 1, createdAt: -1 });

export const Payment =
  mongoose.models.Payment || mongoose.model("Payment", paymentSchema);
