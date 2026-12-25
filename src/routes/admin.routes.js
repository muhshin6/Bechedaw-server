import { Router } from "express";
import * as controller from "../controllers/admin.controller.js";
import * as imageController from "../controllers/image.controller.js";
import { requireAdmin, requireAuth } from "../middlewares/auth.middleware.js";
import {
  validateBody,
  validateParams,
  validateQuery,
} from "../middlewares/validate.middleware.js";
import { asyncHandler } from "../utils/async-handler.js";
import {
  adminAnalyticsQuerySchema,
  adminApplicationQuerySchema,
  adminAuditQuerySchema,
  adminCategoryQuerySchema,
  adminListingFeaturedSchema,
  adminListingQuerySchema,
  adminListingStatusSchema,
  adminOrderQuerySchema,
  adminOrderStatusSchema,
  adminReviewQuerySchema,
  adminSellerQuerySchema,
  adminSellerStatusSchema,
  adminTransactionQuerySchema,
  adminUserQuerySchema,
  adminUserStatusSchema,
  categoryStatusSchema,
  createCategorySchema,
  idParamSchema,
  reviewSchema,
  updateCategorySchema,
  uploadImageSchema,
} from "../utils/schemas.js";
import { orderService as defaultOrderService } from "../services/order.service.js";

export const createAdminRouter = (auth, ordersService = defaultOrderService) => {
  const router = Router();

  router.use(requireAuth(auth), requireAdmin);
  router.use((req, _res, next) => {
    req.ordersService = ordersService;
    next();
  });

  router.get("/status", (req, res) => {
    res.status(200).json({
      status: "ok",
      admin: {
        id: String(req.user._id),
        name: req.user.name,
        email: req.user.email,
        role: req.user.role,
      },
    });
  });

  router.get("/notifications", asyncHandler(controller.getNotifications));
  router.get(
    "/audit-logs",
    validateQuery(adminAuditQuerySchema),
    asyncHandler(controller.getAuditLogs)
  );

  // Shared image upload service for category artwork.
  router.post(
    "/images",
    validateBody(uploadImageSchema),
    asyncHandler(imageController.upload)
  );

  // Categories
  router.get(
    "/categories",
    validateQuery(adminCategoryQuerySchema),
    asyncHandler(controller.listCategories)
  );
  router.post(
    "/categories",
    validateBody(createCategorySchema),
    asyncHandler(controller.createCategory)
  );
  router.patch(
    "/categories/:id/status",
    validateParams(idParamSchema),
    validateBody(categoryStatusSchema),
    asyncHandler(controller.setCategoryStatus)
  );
  router.patch(
    "/categories/:id",
    validateParams(idParamSchema),
    validateBody(updateCategorySchema),
    asyncHandler(controller.updateCategory)
  );
  router.delete(
    "/categories/:id",
    validateParams(idParamSchema),
    asyncHandler(controller.deleteCategory)
  );

  // Seller applications & sellers
  router.get(
    "/applications",
    validateQuery(adminApplicationQuerySchema),
    asyncHandler(controller.listApplications)
  );
  router.get(
    "/applications/:id",
    validateParams(idParamSchema),
    asyncHandler(controller.getApplication)
  );
  router.patch(
    "/applications/:id/review",
    validateParams(idParamSchema),
    validateBody(reviewSchema),
    asyncHandler(controller.reviewApplication)
  );
  router.post(
    "/applications/:id/reconsider",
    validateParams(idParamSchema),
    asyncHandler(controller.reconsiderApplication)
  );

  router.get(
    "/sellers",
    validateQuery(adminSellerQuerySchema),
    asyncHandler(controller.listSellers)
  );
  router.get(
    "/sellers/:id",
    validateParams(idParamSchema),
    asyncHandler(controller.getSellerDetails)
  );
  router.patch(
    "/sellers/:id/status",
    validateParams(idParamSchema),
    validateBody(adminSellerStatusSchema),
    asyncHandler(controller.setSellerStatus)
  );

  // Users
  router.get(
    "/users",
    validateQuery(adminUserQuerySchema),
    asyncHandler(controller.listUsers)
  );
  router.get(
    "/users/:id",
    validateParams(idParamSchema),
    asyncHandler(controller.getUser)
  );
  router.get(
    "/users/:id/orders",
    validateParams(idParamSchema),
    validateQuery(adminOrderQuerySchema),
    asyncHandler(controller.getUserOrders)
  );
  router.post(
    "/users/:id/promote",
    validateParams(idParamSchema),
    asyncHandler(controller.promoteUser)
  );
  router.patch(
    "/users/:id/status",
    validateParams(idParamSchema),
    validateBody(adminUserStatusSchema),
    asyncHandler(controller.setUserBanned)
  );

  router.get(
    "/analytics",
    validateQuery(adminAnalyticsQuerySchema),
    asyncHandler(controller.getAnalytics)
  );

  // Listing moderation
  router.get(
    "/listings",
    validateQuery(adminListingQuerySchema),
    asyncHandler(controller.listListings)
  );
  router.get(
    "/listings/:id",
    validateParams(idParamSchema),
    asyncHandler(controller.getListing)
  );
  router.patch(
    "/listings/:id/review",
    validateParams(idParamSchema),
    validateBody(reviewSchema),
    asyncHandler(controller.reviewListing)
  );
  router.patch(
    "/listings/:id/status",
    validateParams(idParamSchema),
    validateBody(adminListingStatusSchema),
    asyncHandler(controller.updateListingStatus)
  );
  router.patch(
    "/listings/:id/featured",
    validateParams(idParamSchema),
    validateBody(adminListingFeaturedSchema),
    asyncHandler(controller.setListingFeatured)
  );

  // Orders
  router.get(
    "/orders",
    validateQuery(adminOrderQuerySchema),
    asyncHandler(controller.listOrders)
  );
  router.get(
    "/orders/:id",
    validateParams(idParamSchema),
    asyncHandler(controller.getOrder)
  );
  router.patch(
    "/orders/:id/status",
    validateParams(idParamSchema),
    validateBody(adminOrderStatusSchema),
    asyncHandler(controller.updateOrderStatus)
  );
  router.post(
    "/orders/:id/refund",
    validateParams(idParamSchema),
    asyncHandler(controller.refundOrder)
  );

  // Transactions
  router.get(
    "/transactions",
    validateQuery(adminTransactionQuerySchema),
    asyncHandler(controller.listTransactions)
  );
  router.get(
    "/transactions/export",
    validateQuery(adminTransactionQuerySchema),
    asyncHandler(controller.exportTransactions)
  );

  // Reviews
  router.get(
    "/reviews",
    validateQuery(adminReviewQuerySchema),
    asyncHandler(controller.listReviews)
  );
  router.delete(
    "/reviews/:id",
    validateParams(idParamSchema),
    asyncHandler(controller.deleteReview)
  );

  return router;
};
