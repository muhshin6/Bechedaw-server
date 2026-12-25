import { Router } from "express";
import * as controller from "../controllers/contact.controller.js";
import { env } from "../config/env.js";
import { validateBody } from "../middlewares/validate.middleware.js";
import { createRateLimiter } from "../middlewares/rate-limit.middleware.js";
import { asyncHandler } from "../utils/async-handler.js";
import { contactSchema } from "../utils/schemas.js";

export const contactRateLimiter = createRateLimiter({
  windowMs: env.contactRateLimitWindowMs,
  max: env.contactRateLimitMax,
  message: "Too many messages from this address. Please wait a while and try again.",
});

export const createContactRouter = (service, limiter = contactRateLimiter) => {
  const router = Router();

  router.post(
    "/",
    limiter,
    validateBody(contactSchema),
    asyncHandler(controller.send(service))
  );

  return router;
};
