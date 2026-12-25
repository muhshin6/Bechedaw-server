import { User } from "../models/User.js";
import { HttpError } from "../utils/http-error.js";

/** Updates the MongoDB user document shared with BetterAuth. */
export const updateUserProfile = async (userId, data) => {
  const updated = await User.collection.findOneAndUpdate(
    { _id: userId },
    { $set: { ...data, updatedAt: new Date() } },
    { returnDocument: "after" }
  );

  if (!updated) throw new HttpError(401, "Account not found");

  const { password, ...user } = updated;
  return user;
};
