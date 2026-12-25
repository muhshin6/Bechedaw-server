import { updateUserProfile } from "../services/profile.service.js";

export const updateProfile = async (req, res) => {
  const user = await updateUserProfile(req.user._id, req.validated);
  res.status(200).json({ user });
};
