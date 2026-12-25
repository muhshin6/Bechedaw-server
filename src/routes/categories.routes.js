import { Router } from "express";
import * as controller from "../controllers/listing.controller.js";
import { asyncHandler } from "../utils/async-handler.js";

export const createCategoriesRouter = () => {
  const router = Router();
  router.get("/", asyncHandler(controller.listCategories));
  return router;
};
