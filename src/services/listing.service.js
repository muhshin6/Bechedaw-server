import { Category } from "../models/Category.js";
import { Listing } from "../models/Listing.js";
import { User } from "../models/User.js";
import { HttpError } from "../utils/http-error.js";
import { escapeRegex, toObjectId } from "../utils/objectId.js";

const sortMap = {
  newest: { createdAt: -1 },
  price_asc: { price: 1 },
  price_desc: { price: -1 },
  views: { views: -1 },
};

export const enrichListings = async (listings) => {
  if (!listings.length) return [];
  const now = Date.now();

  const categoryIds = [...new Set(listings.map((item) => String(item.categoryId)))];
  const sellerIds = [...new Set(listings.map((item) => String(item.sellerId)))];

  const [categories, sellers] = await Promise.all([
    Category.find({ _id: { $in: categoryIds.map(toObjectId) } })
      .select("name")
      .lean(),
    User.collection
      .find({ _id: { $in: sellerIds } }, { projection: { name: 1 } })
      .toArray(),
  ]);

  const categoryMap = new Map(categories.map((item) => [String(item._id), item.name]));
  const sellerMap = new Map(sellers.map((item) => [String(item._id), item.name]));

  return listings.map((item) => ({
    ...item,
    id: String(item._id),
    availabilityStatus: item.reservedOrderId &&
      (!item.reservationExpiresAt || new Date(item.reservationExpiresAt).getTime() > now)
      ? "reserved"
      : item.status === "sold"
        ? "sold"
        : item.status === "approved"
          ? "available"
          : item.status,
    category: { id: String(item.categoryId), name: categoryMap.get(String(item.categoryId)) || null },
    seller: { id: String(item.sellerId), name: sellerMap.get(String(item.sellerId)) || null },
  }));
};

const ensureActiveCategory = async (categoryId) => {
  const category = await Category.findOne({
    _id: toObjectId(categoryId),
    isActive: true,
  })
    .select("name description image")
    .lean();

  if (!category) {
    throw new HttpError(400, "Invalid or inactive category");
  }

  return category;
};

const paginate = async (filter, query, sort) => {
  const { page, limit } = query;
  const [docs, total] = await Promise.all([
    Listing.find(filter)
      .sort(sort)
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Listing.countDocuments(filter),
  ]);

  return {
    listings: await enrichListings(docs),
    pagination: { page, limit, total, pages: Math.ceil(total / limit) },
  };
};

const publicFilter = (query = {}) => {
  const filter = { status: { $in: ["approved", "sold"] } };

  if (query.q) {
    const pattern = { $regex: escapeRegex(query.q), $options: "i" };
    filter.$or = [{ title: pattern }, { description: pattern }];
  }
  if (query.categoryId) filter.categoryId = toObjectId(query.categoryId);
  if (query.condition) filter.condition = query.condition;
  if (query.minPrice !== undefined || query.maxPrice !== undefined) {
    filter.price = {};
    if (query.minPrice !== undefined) filter.price.$gte = query.minPrice;
    if (query.maxPrice !== undefined) filter.price.$lte = query.maxPrice;
  }
  if (query.location) {
    filter.location = { $regex: escapeRegex(query.location), $options: "i" };
  }
  if (query.featured !== undefined) {
    filter.isFeatured = query.featured === "true";
    if (query.featured === "true") filter.status = "approved";
  }

  return filter;
};

export const browseListings = (query) =>
  paginate(publicFilter(query), query, sortMap[query.sort] || sortMap.newest);

export const getPublicListing = async (id) => {
  const listing = await Listing.findOneAndUpdate(
    { _id: toObjectId(id), status: { $in: ["approved", "sold"] } },
    { $inc: { views: 1 } },
    { returnDocument: "after" }
  ).lean();
  if (!listing) return null;
  return (await enrichListings([listing]))[0];
};

export const getCategoryListings = async (id, query) => {
  const category = await Category.findOne({
    _id: toObjectId(id),
    isActive: true,
  })
    .select("name description image")
    .lean();

  if (!category) {
    throw new HttpError(404, "Category not found");
  }

  const result = await browseListings({ ...query, categoryId: id });
  return {
    category: {
      id: String(category._id),
      name: category.name,
      description: category.description || "",
      image: category.image || "",
    },
    ...result,
  };
};

export const listCategories = async () => {
  const categories = await Category.find({ isActive: true }).sort({ name: 1 }).lean();
  return categories.map((category) => ({
    ...category,
    id: String(category._id),
  }));
};

export const createListing = async (sellerId, data) => {
  await ensureActiveCategory(data.categoryId);
  const created = await Listing.create({
    ...data,
    sellerId: toObjectId(sellerId),
    status: "pending",
  });
  return (await enrichListings([created.toObject()]))[0];
};

export const getSellerListings = (sellerId, query) => {
  const filter = { sellerId: toObjectId(sellerId) };
  if (query.status) filter.status = query.status;
  return paginate(filter, query, sortMap.newest);
};

export const getSellerListing = async (sellerId, id) => {
  const listing = await Listing.findOne({
    _id: toObjectId(id),
    sellerId: toObjectId(sellerId),
  }).lean();
  if (!listing) return null;
  return (await enrichListings([listing]))[0];
};

export const updateSellerListing = async (sellerId, id, data) => {
  if (data.categoryId) {
    await ensureActiveCategory(data.categoryId);
  }
  const listing = await Listing.findOneAndUpdate(
    {
      _id: toObjectId(id),
      sellerId: toObjectId(sellerId),
      reservedOrderId: null,
    },
    { $set: data },
    { returnDocument: "after", runValidators: true }
  ).lean();
  if (!listing) return null;
  return (await enrichListings([listing]))[0];
};

// Seller-driven status moves for the dashboard kanban. Approval decisions
// (pending -> approved/rejected) stay admin-only; sellers mark items sold,
// undo a sold mark, and resubmit rejected listings for review.
const SELLER_STATUS_TRANSITIONS = {
  approved: ["sold"],
  active: ["sold"],
  sold: ["approved"],
  rejected: ["pending"],
  pending: [],
};

export const updateSellerListingStatus = async (sellerId, id, status) => {
  const listing = await Listing.findOne({
    _id: toObjectId(id),
    sellerId: toObjectId(sellerId),
  }).lean();
  if (!listing) return null;

  if (!SELLER_STATUS_TRANSITIONS[listing.status]?.includes(status)) {
    throw new HttpError(409, `A ${listing.status} listing cannot be moved to ${status}`);
  }

  // Re-check reservedOrderId atomically so a checkout that opened between the
  // read and the write cannot be bypassed by a status move.
  const updated = await Listing.findOneAndUpdate(
    {
      _id: toObjectId(id),
      sellerId: toObjectId(sellerId),
      reservedOrderId: null,
      status: listing.status,
    },
    { $set: { status } },
    { returnDocument: "after", runValidators: true }
  ).lean();
  if (!updated) {
    throw new HttpError(409, "This listing is reserved by an open checkout.");
  }
  return (await enrichListings([updated]))[0];
};

export const deleteSellerListing = (sellerId, id) =>
  Listing.findOneAndDelete({
    _id: toObjectId(id),
    sellerId: toObjectId(sellerId),
    reservedOrderId: null,
  }).lean();
