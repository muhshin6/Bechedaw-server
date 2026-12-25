import { Router } from "express";
import { createAdminRouter } from "./admin.routes.js";
import { createAssistantRouter, assistantRateLimiter } from "./assistant.routes.js";
import { createBuyerRouter } from "./buyer.routes.js";
import { createCategoriesRouter } from "./categories.routes.js";
import {
  createListingsRouter,
  createSellerImagesRouter,
  createSellerListingsRouter,
} from "./listings.routes.js";
import { createMeRouter } from "./me.routes.js";
import { createSellerOrdersRouter } from "./seller-orders.routes.js";
import { createSellerProfileRouter } from "./seller-profile.routes.js";
import { createContactRouter } from "./contact.routes.js";
import { orderService as defaultOrderService } from "../services/order.service.js";
import { reviewService as defaultReviewService } from "../services/review.service.js";
import { wishlistService as defaultWishlistService } from "../services/wishlist.service.js";
import { assistantService as defaultAssistantService } from "../services/assistant.service.js";
import { contactService as defaultContactService } from "../services/contact.service.js";

export const createRoutes = (
  auth,
  orderService = defaultOrderService,
  reviewService = defaultReviewService,
  wishlistService = defaultWishlistService,
  assistantService = defaultAssistantService,
  assistantLimiter = assistantRateLimiter,
  contact = defaultContactService,
  contactLimiter
) => {
  const router = Router();

  router.get("/health", (_req, res) => {
    res.status(200).json({ status: "ok", service: "bechedaw-api" });
  });

  router.use("/assistant", createAssistantRouter(assistantService, assistantLimiter));
  router.use("/contact", createContactRouter(contact, contactLimiter));
  router.use(createMeRouter(auth));
  router.use("/admin", createAdminRouter(auth, orderService));
  router.use("/buyer", createBuyerRouter(auth, orderService, reviewService, wishlistService));
  router.use("/categories", createCategoriesRouter());
  router.use("/listings", createListingsRouter(reviewService));
  router.use("/seller/listings", createSellerListingsRouter(auth));
  router.use("/seller/images", createSellerImagesRouter(auth));
  router.use("/seller/orders", createSellerOrdersRouter(auth, orderService));
  router.use("/seller/profile", createSellerProfileRouter(auth));

  return router;
};
