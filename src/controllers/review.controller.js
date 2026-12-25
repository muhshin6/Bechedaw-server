import { HttpError } from "../utils/http-error.js";
import * as defaultService from "../services/review.service.js";

export const listingReviews = (service = defaultService) => async (req, res) => {
  const result = await service.getListingReviews(req.validatedParams.id);
  if (!result) throw new HttpError(404, "Listing not found");
  res.status(200).json(result);
};

export const buyerOrderReview = (service = defaultService) => async (req, res) => {
  const result = await service.getBuyerOrderReview(req.validatedParams.id, req.user._id);
  if (!result) throw new HttpError(404, "Order not found");
  res.status(200).json(result);
};

export const createBuyerOrderReview = (service = defaultService) => async (req, res) => {
  const review = await service.createBuyerOrderReview(
    req.validatedParams.id,
    req.user._id,
    req.validated
  );
  if (!review) throw new HttpError(404, "Order not found");
  res.status(201).json({ review });
};
