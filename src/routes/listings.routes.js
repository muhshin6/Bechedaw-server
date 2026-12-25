import { Router } from "express";
import * as controller from "../controllers/listing.controller.js";
import { requireApprovedSeller, requireAuth } from "../middlewares/auth.middleware.js";
import { validateBody, validateParams, validateQuery } from "../middlewares/validate.middleware.js";
import { asyncHandler } from "../utils/async-handler.js";
import * as reviewController from "../controllers/review.controller.js";
import * as imageController from "../controllers/image.controller.js";
import { reviewService as defaultReviewService } from "../services/review.service.js";
import {
  createListingSchema,
  idParamSchema,
  listingQuerySchema,
  sellerListingQuerySchema,
  sellerListingStatusSchema,
  uploadImageSchema,
  updateListingSchema,
} from "../utils/schemas.js";

export const createListingsRouter = (reviews = defaultReviewService) => {
  const router = Router();

  router.get("/", validateQuery(listingQuerySchema), asyncHandler(controller.browse));
  router.get(
    "/category/:id",
    validateParams(idParamSchema),
    validateQuery(listingQuerySchema),
    asyncHandler(controller.getByCategory)
  );
  router.get(
    "/:id/reviews",
    validateParams(idParamSchema),
    asyncHandler(reviewController.listingReviews(reviews))
  );
  router.get("/:id", validateParams(idParamSchema), asyncHandler(controller.getById));

  return router;
};

export const createSellerListingsRouter = (auth) => {
  const router = Router();

  router.use(requireAuth(auth), requireApprovedSeller);

  router.get(
    "/",
    validateQuery(sellerListingQuerySchema),
    asyncHandler(controller.sellerList)
  );
  router.post(
    "/",
    validateBody(createListingSchema),
    asyncHandler(controller.create)
  );
  router.get(
    "/:id",
    validateParams(idParamSchema),
    asyncHandler(controller.sellerGet)
  );
  router.patch(
    "/:id",
    validateParams(idParamSchema),
    validateBody(updateListingSchema),
    asyncHandler(controller.sellerUpdate)
  );
  router.patch(
    "/:id/status",
    validateParams(idParamSchema),
    validateBody(sellerListingStatusSchema),
    asyncHandler(controller.sellerUpdateStatus)
  );
  router.delete(
    "/:id",
    validateParams(idParamSchema),
    asyncHandler(controller.sellerDelete)
  );

  return router;
};

export const createSellerImagesRouter = (auth) => {
  const router = Router();
  router.use(requireAuth(auth), requireApprovedSeller);
  router.post(
    "/",
    validateBody(uploadImageSchema),
    asyncHandler(imageController.upload)
  );
  return router;
};
