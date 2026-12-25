import mongoose from "mongoose";

const { Schema } = mongoose;

const sellerApplicationSchema = new Schema(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    businessName: { type: String, required: true, trim: true },
    businessDescription: { type: String, required: true, trim: true },
    nidOrDocument: { type: String, required: true, trim: true },
    legacyRegistration: { type: Boolean, default: false },
    status: {
      type: String,
      enum: ["pending", "approved", "rejected"],
      default: "pending",
      index: true,
    },
    reviewedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    reviewedAt: { type: Date, default: null },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
    collection: "sellerApplications",
  }
);

sellerApplicationSchema.index({ userId: 1, status: 1 });
sellerApplicationSchema.index({ status: 1, createdAt: -1 });
sellerApplicationSchema.index(
  { userId: 1 },
  {
    unique: true,
    partialFilterExpression: { status: "pending" },
    name: "one_pending_seller_application_per_user",
  }
);

export const SellerApplication =
  mongoose.models.SellerApplication ||
  mongoose.model("SellerApplication", sellerApplicationSchema);
