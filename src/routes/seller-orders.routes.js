import { Router } from "express";
import * as controller from "../controllers/order.controller.js";
import { requireApprovedSeller, requireAuth } from "../middlewares/auth.middleware.js";
import { validateBody, validateParams, validateQuery } from "../middlewares/validate.middleware.js";
import { asyncHandler } from "../utils/async-handler.js";
import { idParamSchema, orderQuerySchema, updateOrderStatusSchema } from "../utils/schemas.js";

export const createSellerOrdersRouter = (auth, service) => {
  const router = Router();
  router.use(requireAuth(auth), requireApprovedSeller);
  router.get("/", validateQuery(orderQuerySchema), asyncHandler(controller.sellerList(service)));
  router.get("/:id", validateParams(idParamSchema), asyncHandler(controller.sellerGet(service)));
  router.patch(
    "/:id/status",
    validateParams(idParamSchema),
    validateBody(updateOrderStatusSchema),
    asyncHandler(controller.updateStatus(service))
  );
  return router;
};
