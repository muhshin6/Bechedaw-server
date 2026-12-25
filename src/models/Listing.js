import mongoose from "mongoose";

const { Schema } = mongoose;

const listingSchema = new Schema(
  {
    title: { type: String, required: true, trim: true },
    description: { type: String, default: "" },
    images: { type: [String], default: [] },
    price: { type: Number, required: true, min: 0 },
    categoryId: {
      type: Schema.Types.ObjectId,
      ref: "Category",
      required: true,
      index: true,
    },
    condition: {
      type: String,
      enum: ["new", "like-new", "used", "refurbished"],
      required: true,
    },
    location: { type: String, default: "" },
    sellerId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    reservedOrderId: {
      type: Schema.Types.ObjectId,
      ref: "Order",
      default: null,
      index: true,
    },
    reservationExpiresAt: { type: Date, default: null, index: true },
    soldOrderId: {
      type: Schema.Types.ObjectId,
      ref: "Order",
      default: null,
      index: true,
    },
    status: {
      type: String,
      enum: ["pending", "approved", "rejected", "sold", "active"],
      default: "pending",
      index: true,
    },
    isFeatured: { type: Boolean, default: false },
    views: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true, collection: "listings" }
);

listingSchema.index({ title: "text", description: "text" });
listingSchema.index({ status: 1, categoryId: 1 });
listingSchema.index({ status: 1, createdAt: -1 });
listingSchema.index({ isFeatured: 1, status: 1 });

export const Listing =
  mongoose.models.Listing || mongoose.model("Listing", listingSchema);
