import { uploadListingImage } from "../services/image.service.js";

export const upload = async (req, res) => {
  const image = await uploadListingImage(req.validated);
  res.status(201).json({ image });
};
