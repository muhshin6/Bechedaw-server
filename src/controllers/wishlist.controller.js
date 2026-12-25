import * as defaultService from "../services/wishlist.service.js";

export const list = (service = defaultService) => async (req, res) => {
  res.status(200).json(await service.getBuyerWishlist(req.user._id));
};

export const add = (service = defaultService) => async (req, res) => {
  res.status(200).json(await service.addBuyerWishlistItem(req.user._id, req.validatedParams.id));
};

export const remove = (service = defaultService) => async (req, res) => {
  res.status(200).json(await service.removeBuyerWishlistItem(req.user._id, req.validatedParams.id));
};
