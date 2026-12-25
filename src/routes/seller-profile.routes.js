import { Router } from "express";
import { requireAuth, requireRole } from "../middlewares/auth.middleware.js";
import { validateBody } from "../middlewares/validate.middleware.js";
import { asyncHandler } from "../utils/async-handler.js";
import { updateSellerProfileSchema } from "../utils/schemas.js";
import { updateProfile } from "../controllers/me.controller.js";

export const createSellerProfileRouter = (auth) => {
  const router = Router();

  router.patch(
    "/",
    requireAuth(auth),
    requireRole("seller"),
    validateBody(updateSellerProfileSchema),
    asyncHandler(updateProfile)
  );

  return router;
};
