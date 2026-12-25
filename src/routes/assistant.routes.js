import { Router } from "express";
import * as controller from "../controllers/assistant.controller.js";
import { env } from "../config/env.js";
import { validateBody } from "../middlewares/validate.middleware.js";
import { createRateLimiter } from "../middlewares/rate-limit.middleware.js";
import { asyncHandler } from "../utils/async-handler.js";
import { assistantQuerySchema } from "../utils/schemas.js";

export const assistantRateLimiter = createRateLimiter({
  windowMs: env.assistantRateLimitWindowMs,
  max: env.assistantRateLimitMax,
  message: "Too many assistant requests. Please wait a moment and try again.",
});

export const createAssistantRouter = (service, limiter = assistantRateLimiter) => {
  const router = Router();

  router.post(
    "/query",
    limiter,
    validateBody(assistantQuerySchema),
    asyncHandler(controller.query(service))
  );

  return router;
};
