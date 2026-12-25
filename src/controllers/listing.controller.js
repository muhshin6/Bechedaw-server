import { HttpError } from "../utils/http-error.js";
import * as service from "../services/listing.service.js";

export const browse = async (req, res) => {
  const result = await service.browseListings(req.validatedQuery);
  res.status(200).json(result);
};

export const getById = async (req, res) => {
  const listing = await service.getPublicListing(req.validatedParams.id);
  if (!listing) throw new HttpError(404, "Listing not found");
  res.status(200).json({ listing });
};

export const getByCategory = async (req, res) => {
  const result = await service.getCategoryListings(
    req.validatedParams.id,
    req.validatedQuery
  );
  res.status(200).json(result);
};

export const listCategories = async (_req, res) => {
  res.status(200).json({ categories: await service.listCategories() });
};

export const create = async (req, res) => {
  const listing = await service.createListing(req.user._id, req.validated);
  res.status(201).json({ listing });
};

export const sellerList = async (req, res) => {
  const result = await service.getSellerListings(req.user._id, req.validatedQuery);
  res.status(200).json(result);
};

export const sellerGet = async (req, res) => {
  const listing = await service.getSellerListing(
    req.user._id,
    req.validatedParams.id
  );
  if (!listing) throw new HttpError(404, "Listing not found");
  res.status(200).json({ listing });
};

export const sellerUpdate = async (req, res) => {
  const listing = await service.updateSellerListing(
    req.user._id,
    req.validatedParams.id,
    req.validated
  );
  if (!listing) throw new HttpError(404, "Listing not found");
  res.status(200).json({ listing });
};

export const sellerUpdateStatus = async (req, res) => {
  const listing = await service.updateSellerListingStatus(
    req.user._id,
    req.validatedParams.id,
    req.validated.status
  );
  if (!listing) throw new HttpError(404, "Listing not found");
  res.status(200).json({ listing });
};

export const sellerDelete = async (req, res) => {
  const listing = await service.deleteSellerListing(
    req.user._id,
    req.validatedParams.id
  );
  if (!listing) throw new HttpError(404, "Listing not found");
  res.status(200).json({ message: "Listing deleted" });
};
