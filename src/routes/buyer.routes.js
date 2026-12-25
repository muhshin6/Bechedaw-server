import { Router } from "express";
import * as controller from "../controllers/buyer.controller.js";
import { requireBuyer, requireAuth } from "../middlewares/auth.middleware.js";
import { validateBody, validateParams, validateQuery } from "../middlewares/validate.middleware.js";
import { asyncHandler } from "../utils/async-handler.js";
import { createSellerApplicationSchema } from "../utils/schemas.js";
import { createOrderSchema, idParamSchema, orderQuerySchema } from "../utils/schemas.js";
import * as orderController from "../controllers/order.controller.js";
import * as reviewController from "../controllers/review.controller.js";
import * as wishlistController from "../controllers/wishlist.controller.js";
import { reviewService as defaultReviewService } from "../services/review.service.js";
import { wishlistService as defaultWishlistService } from "../services/wishlist.service.js";
import { createReviewSchema } from "../utils/schemas.js";

export const createBuyerRouter = (
  auth,
  orderService,
  reviews = defaultReviewService,
  wishlist = defaultWishlistService
) => {
  const router = Router();

  router.use(requireAuth(auth), requireBuyer);

  router.get("/applications/current", asyncHandler(controller.currentApplication));
  router.delete("/applications/current", asyncHandler(controller.cancelCurrentApplication));
  router.post(
    "/applications",
    validateBody(createSellerApplicationSchema),
    asyncHandler(controller.submitApplication)
  );
  router.get("/orders", validateQuery(orderQuerySchema), asyncHandler(orderController.buyerList(orderService)));
  router.post(
    "/orders",
    validateBody(createOrderSchema),
    asyncHandler(orderController.create(orderService))
  );
  router.post(
    "/orders/:id/cancel",
    validateParams(idParamSchema),
    asyncHandler(orderController.buyerCancelCheckout(orderService))
  );
  router.post(
    "/orders/:id/checkout",
    validateParams(idParamSchema),
    asyncHandler(orderController.buyerContinueCheckout(orderService))
  );
  router.delete(
    "/orders/:id/history",
    validateParams(idParamSchema),
    asyncHandler(orderController.buyerRemoveOrderHistory(orderService))
  );
  router.get(
    "/orders/:id/review",
    validateParams(idParamSchema),
    asyncHandler(reviewController.buyerOrderReview(reviews))
  );
  router.post(
    "/orders/:id/review",
    validateParams(idParamSchema),
    validateBody(createReviewSchema),
    asyncHandler(reviewController.createBuyerOrderReview(reviews))
  );
  router.get("/wishlist", asyncHandler(wishlistController.list(wishlist)));
  router.post(
    "/wishlist/:id",
    validateParams(idParamSchema),
    asyncHandler(wishlistController.add(wishlist))
  );
  router.delete(
    "/wishlist/:id",
    validateParams(idParamSchema),
    asyncHandler(wishlistController.remove(wishlist))
  );
  router.get(
    "/orders/:id",
    validateParams(idParamSchema),
    asyncHandler(orderController.buyerGet(orderService))
  );

  return router;
};
