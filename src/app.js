// import express from "express";
// import { corsMiddleware } from "./config/cors.js";
// import { mountAuthRoutes } from "./routes/auth.routes.js";
// import { createRoutes } from "./routes/index.js";
// import { notFound, errorHandler } from "./middlewares/error.middleware.js";
// import { orderService as defaultOrderService } from "./services/order.service.js";
// import * as orderController from "./controllers/order.controller.js";
// import { asyncHandler } from "./utils/async-handler.js";
// import { reviewService as defaultReviewService } from "./services/review.service.js";
// import { wishlistService as defaultWishlistService } from "./services/wishlist.service.js";
// import { assistantService as defaultAssistantService } from "./services/assistant.service.js";
// import { contactService as defaultContactService } from "./services/contact.service.js";

// export const createApp = (
//   auth,
//   configure,
//   {
//     orders = defaultOrderService,
//     reviews = defaultReviewService,
//     wishlist = defaultWishlistService,
//     assistant = defaultAssistantService,
//     assistantLimiter,
//     contact = defaultContactService,
//     contactLimiter,
//   } = {}
// ) => {
//   const app = express();

//   app.set("trust proxy", 1);
//   app.use(corsMiddleware);
//   mountAuthRoutes(app, auth);

//   // Stripe needs the untouched request bytes to verify the webhook signature.
//   app.post(
//     "/api/payments/webhook",
//     express.raw({ type: "application/json" }),
//     asyncHandler(orderController.stripeWebhook(orders))
//   );

//   app.use(express.json({ limit: "8mb" }));
//   app.use(express.urlencoded({ extended: true }));

//   app.use(
//     "/api",
//     createRoutes(auth, orders, reviews, wishlist, assistant, assistantLimiter, contact, contactLimiter)
//   );
//   app.get("/", (_req, res) => {
//     res.status(200).json({
//       success: true,
//       message: "Welcome to Bechedaw API!",
//       status: "Server is running",
//       version: "1.0.0",
//     });
//   });
//   configure?.(app);
//   app.use(notFound);
//   app.use(errorHandler);

//   return app;
// };



import express from "express";
import { corsMiddleware } from "./config/cors.js";
import { mountAuthRoutes } from "./routes/auth.routes.js";
import { createRoutes } from "./routes/index.js";
import { notFound, errorHandler } from "./middlewares/error.middleware.js";
import { orderService as defaultOrderService } from "./services/order.service.js";
import * as orderController from "./controllers/order.controller.js";
import { asyncHandler } from "./utils/async-handler.js";
import { reviewService as defaultReviewService } from "./services/review.service.js";
import { wishlistService as defaultWishlistService } from "./services/wishlist.service.js";
import { assistantService as defaultAssistantService } from "./services/assistant.service.js";
import { contactService as defaultContactService } from "./services/contact.service.js";

export const createApp = (
  auth,
  configure,
  {
    orders = defaultOrderService,
    reviews = defaultReviewService,
    wishlist = defaultWishlistService,
    assistant = defaultAssistantService,
    assistantLimiter,
    contact = defaultContactService,
    contactLimiter,
  } = {}
) => {
  const app = express();

  app.set("trust proxy", 1);

  app.use(corsMiddleware);

  mountAuthRoutes(app, auth);

  // Stripe webhook must receive the raw request body.
  app.post(
    "/api/payments/webhook",
    express.raw({ type: "application/json" }),
    asyncHandler(orderController.stripeWebhook(orders))
  );

  app.use(express.json({ limit: "8mb" }));
  app.use(express.urlencoded({ extended: true }));

  app.use(
    "/api",
    createRoutes(
      auth,
      orders,
      reviews,
      wishlist,
      assistant,
      assistantLimiter,
      contact,
      contactLimiter
    )
  );

  app.get("/", (_req, res) => {
    res.status(200).json({
      success: true,
      message: "Welcome to Bechedaw API!",
      status: "Server is running",
      version: "1.0.0",
    });
  });

  configure?.(app);

  app.use(notFound);
  app.use(errorHandler);

  return app;
};

