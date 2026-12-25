import mongoose from "mongoose";

const { Schema } = mongoose;

const categorySchema = new Schema(
  {
    name: { type: String, required: true, unique: true, trim: true },
    description: { type: String, default: "" },
    image: { type: String, default: "" },
    isActive: { type: Boolean, default: true, index: true },
  },
  { timestamps: { createdAt: true, updatedAt: false }, collection: "categories" }
);

export const Category =
  mongoose.models.Category || mongoose.model("Category", categorySchema);
