import * as service from "../services/admin.service.js";

/* Categories */
export const listCategories = async (req, res) => {
  res.status(200).json(await service.listCategories(req.validatedQuery));
};

export const createCategory = async (req, res) => {
  res.status(201).json({ category: await service.createCategory(req.validated) });
};

export const updateCategory = async (req, res) => {
  res.status(200).json({
    category: await service.updateCategory(req.validatedParams.id, req.validated),
  });
};

export const setCategoryStatus = async (req, res) => {
  res.status(200).json({
    category: await service.setCategoryActive(
      req.validatedParams.id,
      req.validated.isActive
    ),
  });
};

export const deleteCategory = async (req, res) => {
  const category = await service.deleteCategory(req.validatedParams.id, req.user._id);
  res.status(200).json({ message: "Category deleted", category });
};

/* Seller applications */
export const listApplications = async (req, res) => {
  res.status(200).json(await service.listApplications(req.validatedQuery));
};

export const listSellers = async (req, res) => {
  res.status(200).json(await service.listSellers(req.validatedQuery));
};

export const getSellerDetails = async (req, res) => {
  res.status(200).json(await service.getSellerDetails(req.validatedParams.id));
};

export const setSellerStatus = async (req, res) => {
  res.status(200).json({
    seller: await service.setSellerStatus(
      req.validatedParams.id,
      req.user._id,
      req.validated.status
    ),
  });
};

export const reconsiderApplication = async (req, res) => {
  res.status(200).json({
    application: await service.reconsiderApplication(
      req.validatedParams.id,
      req.user._id
    ),
  });
};

export const listUsers = async (req, res) => {
  res.status(200).json(await service.listUsers(req.validatedQuery));
};

export const getUser = async (req, res) => {
  res.status(200).json({ user: await service.getUser(req.validatedParams.id) });
};

export const getUserOrders = async (req, res) => {
  res.status(200).json(await service.getUserOrders(req.validatedParams.id, req.validatedQuery));
};

export const promoteUser = async (req, res) => {
  res.status(200).json({
    user: await service.promoteUserToSeller(req.validatedParams.id, req.user._id),
  });
};

export const setUserBanned = async (req, res) => {
  res.status(200).json({
    user: await service.setUserBanned(
      req.validatedParams.id,
      req.user._id,
      req.validated.isBanned
    ),
  });
};

export const getAnalytics = async (req, res) => {
  res.status(200).json(await service.getMarketplaceAnalytics(req.validatedQuery));
};

export const getNotifications = async (_req, res) => {
  res.status(200).json(await service.getAdminNotifications());
};

export const getAuditLogs = async (req, res) => {
  res.status(200).json(await service.getAuditLogs(req.validatedQuery));
};

export const getApplication = async (req, res) => {
  res.status(200).json({
    application: await service.getApplication(req.validatedParams.id),
  });
};

export const reviewApplication = async (req, res) => {
  res.status(200).json({
    application: await service.reviewApplication(
      req.validatedParams.id,
      req.user._id,
      req.validated.status
    ),
  });
};

/* Listing moderation */
export const listListings = async (req, res) => {
  res.status(200).json(await service.listModerationListings(req.validatedQuery));
};

export const getListing = async (req, res) => {
  res.status(200).json({
    listing: await service.getModerationListing(req.validatedParams.id),
  });
};

export const reviewListing = async (req, res) => {
  res.status(200).json({
    listing: await service.reviewListing(
      req.validatedParams.id,
      req.validated.status,
      req.user._id
    ),
  });
};

export const updateListingStatus = async (req, res) => {
  res.status(200).json({
    listing: await service.updateListingStatus(
      req.validatedParams.id,
      req.validated.status,
      req.user._id
    ),
  });
};

export const setListingFeatured = async (req, res) => {
  res.status(200).json({
    listing: await service.setListingFeatured(
      req.validatedParams.id,
      req.validated.isFeatured,
      req.user._id
    ),
  });
};

/* Orders */
export const listOrders = async (req, res) => {
  res.status(200).json(await service.listAdminOrders(req.validatedQuery));
};

export const getOrder = async (req, res) => {
  res.status(200).json({ order: await service.getAdminOrder(req.validatedParams.id) });
};

export const updateOrderStatus = async (req, res) => {
  res.status(200).json({
    order: await service.updateAdminOrderStatus(
      req.validatedParams.id,
      req.validated.status,
      req.user._id,
      req.ordersService
    ),
  });
};

export const refundOrder = async (req, res) => {
  res.status(200).json({
    order: await service.refundAdminOrder(
      req.validatedParams.id,
      req.user._id,
      req.ordersService
    ),
  });
};

/* Transactions */
export const listTransactions = async (req, res) => {
  res.status(200).json(await service.listTransactions(req.validatedQuery));
};

export const exportTransactions = async (req, res) => {
  const csv = await service.exportTransactionsCsv(req.validatedQuery);
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", 'attachment; filename="bechedaw-transactions.csv"');
  res.status(200).send(csv);
};

/* Reviews */
export const listReviews = async (req, res) => {
  res.status(200).json(await service.listAdminReviews(req.validatedQuery));
};

export const deleteReview = async (req, res) => {
  res.status(200).json(await service.deleteAdminReview(req.validatedParams.id, req.user._id));
};
