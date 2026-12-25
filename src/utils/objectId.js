import mongoose from "mongoose";

export const isObjectId = (value) =>
  typeof value === "string" && /^[0-9a-fA-F]{24}$/.test(value);

export const toObjectId = (value) => new mongoose.Types.ObjectId(value);

export const escapeRegex = (value) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
