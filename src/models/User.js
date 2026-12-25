import mongoose from "mongoose";

const { Schema } = mongoose;

const userSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    password: {
      type: String,
      select: false,
      validate: {
        validator: (value) =>
          !value ||
          (value.length >= 6 && /[A-Z]/.test(value) && /[a-z]/.test(value)),
        message:
          "Password must be at least 6 characters with one uppercase and one lowercase letter",
      },
    },
    profileImage: { type: String, default: "" },
    phone: { type: String, default: "" },
    address: { type: String, default: "" },
    role: {
      type: String,
      enum: ["admin", "buyer", "seller"],
      default: "buyer",
      index: true,
    },
    sellerStatus: {
      type: String,
      enum: ["pending", "approved", "rejected"],
      default: undefined,
      index: true,
    },
    businessName: { type: String, default: "" },
    businessDescription: { type: String, default: "" },
    isBanned: { type: Boolean, default: false },
    wishlist: [{ type: Schema.Types.ObjectId, ref: "Listing" }],
  },
  { timestamps: true, collection: "users" }
);

export const User = mongoose.models.User || mongoose.model("User", userSchema);
