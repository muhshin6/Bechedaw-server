import { Router } from "express";
import { requireAuth } from "../middlewares/auth.middleware.js";
import { validateBody } from "../middlewares/validate.middleware.js";
import { asyncHandler } from "../utils/async-handler.js";
import { updateProfileSchema, uploadImageSchema } from "../utils/schemas.js";
import { updateProfile } from "../controllers/me.controller.js";
import { upload } from "../controllers/image.controller.js";

export const createMeRouter = (auth) => {
  const router = Router();

  router.get("/me", requireAuth(auth), (req, res) => {
    const { password, ...user } = req.user;
    res.status(200).json({ user });
  });

  router.patch(
    "/me",
    requireAuth(auth),
    validateBody(updateProfileSchema),
    asyncHandler(updateProfile)
  );

  router.post(
    "/me/image",
    requireAuth(auth),
    validateBody(uploadImageSchema),
    asyncHandler(upload)
  );

  return router;
};
