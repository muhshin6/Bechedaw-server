import { AdminAuditLog } from "../models/AdminAuditLog.js";
import { Category } from "../models/Category.js";
import { Listing } from "../models/Listing.js";
import { Order } from "../models/Order.js";
import { Payment } from "../models/Payment.js";
import { Review } from "../models/Review.js";
import { SellerApplication } from "../models/SellerApplication.js";
import { User } from "../models/User.js";
import { HttpError } from "../utils/http-error.js";
import { enrichListings } from "./listing.service.js";
import { escapeRegex, isObjectId, toObjectId } from "../utils/objectId.js";

const paginationOf = (page, limit, total) => ({
  page,
  limit,
  total,
  pages: Math.ceil(total / limit),
});

const adminSortMap = {
  newest: { createdAt: -1, _id: 1 },
  oldest: { createdAt: 1, _id: 1 },
  name: { name: 1, _id: 1 },
  price_asc: { price: 1, _id: 1 },
  price_desc: { price: -1, _id: 1 },
};

const sortFor = (query, fallback = { createdAt: -1, _id: 1 }) =>
  adminSortMap[query?.sort] || fallback;

const dateRangeMatch = (query) => {
  if (!query?.from && !query?.to) return {};
  const createdAt = {};
  if (query.from) createdAt.$gte = new Date(query.from);
  if (query.to) {
    const end = new Date(query.to);
    end.setHours(23, 59, 59, 999);
    createdAt.$lte = end;
  }
  return { createdAt };
};

const recordAudit = async (actorId, action, targetType, targetId, details = {}) => {
  try {
    await AdminAuditLog.create({
      actorId: String(actorId || ""),
      action,
      targetType,
      targetId: String(targetId || ""),
      details,
    });
  } catch (error) {
    console.error("[admin-audit] failed to record action", action, error?.message);
  }
};

const paginate = async (model, filter, query, sort = { createdAt: -1 }) => {
  const { page, limit } = query;
  const [docs, total] = await Promise.all([
    model
      .find(filter)
      .sort(sort)
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    model.countDocuments(filter),
  ]);
  return { docs, total, pagination: paginationOf(page, limit, total) };
};

/* ------------------------------- Categories ------------------------------ */

const listingCounts = async () => {
  const rows = await Listing.aggregate([
    { $group: { _id: "$categoryId", count: { $sum: 1 } } },
  ]);
  return new Map(rows.map((row) => [String(row._id), row.count]));
};

const serializeCategory = (category, counts) => ({
  ...category,
  id: String(category._id),
  listingCount: counts?.get(String(category._id)) || 0,
});

export const listCategories = async (query) => {
  const filter = query.isActive ? { isActive: query.isActive === "true" } : {};
  if (query.q) {
    const pattern = new RegExp(escapeRegex(query.q), "i");
    filter.$or = [{ name: pattern }, { description: pattern }];
  }
  const { docs, total, pagination } = await paginate(
    Category,
    filter,
    query,
    { name: 1 }
  );
  const counts = await listingCounts();
  return {
    categories: docs.map((category) => serializeCategory(category, counts)),
    pagination,
  };
};

const assertUniqueName = async (name, exceptId) => {
  const filter = { name };
  if (exceptId) filter._id = { $ne: toObjectId(exceptId) };
  const existing = await Category.findOne(filter).lean();
  if (existing) throw new HttpError(409, "A category with that name already exists");
};

export const createCategory = async (data) => {
  await assertUniqueName(data.name);
  const category = await Category.create(data);
  return serializeCategory(category.toObject(), await listingCounts());
};

export const updateCategory = async (id, data) => {
  if (Object.hasOwn(data, "name")) await assertUniqueName(data.name, id);
  const category = await Category.findByIdAndUpdate(
    toObjectId(id),
    { $set: data },
    { returnDocument: "after", runValidators: true }
  ).lean();
  if (!category) throw new HttpError(404, "Category not found");
  return serializeCategory(category, await listingCounts());
};

export const setCategoryActive = async (id, isActive) =>
  updateCategory(id, { isActive });

export const deleteCategory = async (id, adminId) => {
  const objectId = toObjectId(id);
  const category = await Category.findById(objectId).lean();
  if (!category) throw new HttpError(404, "Category not found");

  const referenced = await Listing.countDocuments({ categoryId: objectId });
  if (referenced > 0) {
    throw new HttpError(
      409,
      "Cannot delete a category referenced by listings. Deactivate it instead."
    );
  }

  await Category.deleteOne({ _id: objectId });
  await recordAudit(adminId, "category.delete", "category", String(category._id), {
    name: category.name,
  });
  return { id: String(category._id), name: category.name };
};

/* --------------------------- Seller applications ------------------------- */

const enrichApplications = async (applications) => {
  if (!applications.length) return [];

  const userIds = [...new Set(applications.map((item) => String(item.userId)))];
  const reviewerIds = [
    ...new Set(
      applications
        .map((item) => item.reviewedBy && String(item.reviewedBy))
        .filter(Boolean)
    ),
  ];

  const [users, reviewers] = await Promise.all([
    User.collection
      .find(
        { _id: { $in: userIds } },
        {
          projection: {
            name: 1,
            email: 1,
            role: 1,
            sellerStatus: 1,
            profileImage: 1,
            image: 1,
          },
        }
      )
      .toArray(),
    reviewerIds.length
      ? User.collection
          .find({ _id: { $in: reviewerIds } }, { projection: { name: 1, email: 1 } })
          .toArray()
      : [],
  ]);

  const userMap = new Map(users.map((user) => [String(user._id), user]));
  const reviewerMap = new Map(reviewers.map((user) => [String(user._id), user]));

  return applications.map((item) => {
    const user = userMap.get(String(item.userId));
    const reviewer = item.reviewedBy
      ? reviewerMap.get(String(item.reviewedBy))
      : null;
    return {
      ...item,
      id: String(item._id),
      userId: String(item.userId),
      user: user
        ? {
            id: String(user._id),
            name: user.name,
            email: user.email,
            role: user.role,
            sellerStatus: user.sellerStatus || null,
            profileImage: user.profileImage || user.image || "",
          }
        : null,
      reviewedBy: item.reviewedBy ? String(item.reviewedBy) : null,
      reviewedByName: reviewer?.name || null,
    };
  });
};

export const listApplications = async (query) => {
  const filter = query.status ? { status: query.status } : {};
  if (query.q) {
    const pattern = new RegExp(escapeRegex(query.q), "i");
    const matchingUsers = await User.collection
      .find({ $or: [{ name: pattern }, { email: pattern }] }, { projection: { _id: 1 } })
      .toArray();
    const clauses = [{ businessName: pattern }];
    const userIds = matchingUsers
      .map((user) => String(user._id))
      .filter(isObjectId)
      .map(toObjectId);
    if (userIds.length) clauses.push({ userId: { $in: userIds } });
    filter.$or = clauses;
  }
  const { docs, total, pagination } = await paginate(
    SellerApplication,
    filter,
    query,
    query.sort === "oldest" ? { createdAt: 1, _id: 1 } : { createdAt: -1, _id: 1 }
  );
  return {
    applications: await enrichApplications(docs),
    pagination,
  };
};

const sellerStatsMaps = async (sellerIds) => {
  const ids = sellerIds.map(toObjectId);
  const [listingRows, orderRows] = await Promise.all([
    Listing.aggregate([
      { $match: { sellerId: { $in: ids } } },
      {
        $group: {
          _id: "$sellerId",
          totalListings: { $sum: 1 },
          activeListings: {
            $sum: { $cond: [{ $in: ["$status", ["approved", "active"]] }, 1, 0] },
          },
          soldListings: { $sum: { $cond: [{ $eq: ["$status", "sold"] }, 1, 0] } },
        },
      },
    ]),
    Order.aggregate([
      { $match: { sellerId: { $in: ids }, paymentStatus: "paid" } },
      {
        $group: {
          _id: "$sellerId",
          totalSales: { $sum: 1 },
          revenue: { $sum: "$amount" },
        },
      },
    ]),
  ]);
  return {
    listings: new Map(listingRows.map((row) => [String(row._id), row])),
    orders: new Map(orderRows.map((row) => [String(row._id), row])),
  };
};

export const listSellers = async (query) => {
  const filter = { role: "seller" };
  if (query.status) filter.sellerStatus = query.status;
  if (query.q) {
    const pattern = new RegExp(escapeRegex(query.q), "i");
    filter.$or = [{ name: pattern }, { email: pattern }];
  }

  const { page, limit } = query;
  const [docs, total] = await Promise.all([
    User.collection
      .find(
        filter,
        {
          projection: {
            name: 1,
            email: 1,
            sellerStatus: 1,
            createdAt: 1,
            profileImage: 1,
            image: 1,
            businessName: 1,
            isBanned: 1,
          },
        }
      )
      .sort(sortFor(query))
      .skip((page - 1) * limit)
      .limit(limit)
      .toArray(),
    User.collection.countDocuments(filter),
  ]);

  const stats = await sellerStatsMaps(docs.map((seller) => String(seller._id)));
  return {
    sellers: docs.map((seller) => {
      const id = String(seller._id);
      const listingStats = stats.listings.get(id) || {};
      const orderStats = stats.orders.get(id) || {};
      return {
        id,
        name: seller.name || "",
        email: seller.email || "",
        status: seller.sellerStatus || "unknown",
        registeredAt: seller.createdAt || null,
        profileImage: seller.profileImage || seller.image || "",
        businessName: seller.businessName || "",
        isBanned: seller.isBanned === true,
        totalListings: listingStats.totalListings || 0,
        activeListings: listingStats.activeListings || 0,
        soldListings: listingStats.soldListings || 0,
        totalSales: orderStats.totalSales || 0,
        revenue: orderStats.revenue || 0,
      };
    }),
    pagination: paginationOf(page, limit, total),
  };
};

export const getSellerDetails = async (id) => {
  const seller = await User.collection.findOne(
    { _id: String(id), role: "seller" },
    { projection: adminUserProjection }
  );
  if (!seller) throw new HttpError(404, "Seller not found");

  const stats = await sellerStatsMaps([String(seller._id)]);
  const listingStats = stats.listings.get(String(seller._id)) || {};
  const orderStats = stats.orders.get(String(seller._id)) || {};
  const [listings, orders, application] = await Promise.all([
    Listing.find({ sellerId: toObjectId(String(seller._id)) })
      .sort({ createdAt: -1 })
      .limit(10)
      .lean(),
    Order.find({ sellerId: toObjectId(String(seller._id)), paymentStatus: "paid" })
      .sort({ createdAt: -1 })
      .limit(10)
      .lean(),
    SellerApplication.findOne({ userId: String(seller._id) }).sort({ createdAt: -1 }).lean(),
  ]);

  return {
    seller: {
      ...serializeAdminUser(seller),
      totalListings: listingStats.totalListings || 0,
      activeListings: listingStats.activeListings || 0,
      soldListings: listingStats.soldListings || 0,
      totalSales: orderStats.totalSales || 0,
      revenue: orderStats.revenue || 0,
    },
    listings: await enrichListings(listings),
    orders,
    application: application ? (await enrichApplications([application]))[0] : null,
  };
};

export const setSellerStatus = async (id, adminId, status) => {
  if (status !== "rejected") throw new HttpError(400, "Unsupported seller status");
  const sellerId = String(id);
  const seller = await User.collection.findOne({ _id: sellerId });
  if (!seller || seller.role !== "seller") throw new HttpError(404, "Seller not found");
  if (seller.sellerStatus !== "approved") {
    throw new HttpError(409, "Only approved sellers can be rejected");
  }

  const updated = await User.collection.findOneAndUpdate(
    { _id: sellerId, role: "seller", sellerStatus: "approved" },
    { $set: { sellerStatus: "rejected" } },
    { returnDocument: "after" }
  );
  if (!updated) throw new HttpError(409, "Seller status changed while updating");

  const reviewedBy = isObjectId(String(adminId)) ? toObjectId(String(adminId)) : null;
  const app = await SellerApplication.findOne({ userId: sellerId })
    .sort({ createdAt: -1 });
  if (app) {
    await SellerApplication.updateOne(
      { _id: app._id },
      { $set: { status: "rejected", reviewedBy, reviewedAt: new Date() } }
    );
  } else {
    await SellerApplication.create({
      userId: sellerId,
      businessName: seller.businessName || seller.name || "Seller",
      businessDescription: seller.businessDescription || "Legacy seller registration.",
      nidOrDocument: "Not provided at registration",
      legacyRegistration: true,
      status: "rejected",
      reviewedBy,
      reviewedAt: new Date(),
    });
  }
  await recordAudit(adminId, "seller.reject", "user", sellerId, {
    previousStatus: "approved",
    status: "rejected",
  });
  return serializeAdminUser(updated);
};

export const reconsiderApplication = async (id, adminId) => {
  const application = await SellerApplication.findById(toObjectId(id));
  if (!application) throw new HttpError(404, "Seller application not found");
  if (application.status !== "rejected") {
    throw new HttpError(409, "Only rejected applications can be reconsidered");
  }
  const applicantId = String(application.userId);
  const applicant = await User.collection.findOne({ _id: applicantId });
  if (!applicant) throw new HttpError(404, "Applicant account not found");
  if (applicant.isBanned) {
    throw new HttpError(409, "Banned accounts cannot be reconsidered for seller access");
  }

  const updated = await SellerApplication.findOneAndUpdate(
    { _id: toObjectId(id), status: "rejected" },
    { $set: { status: "pending" }, $unset: { reviewedBy: 1, reviewedAt: 1 } },
    { returnDocument: "after" }
  ).lean();
  if (!updated) throw new HttpError(409, "Application status changed while updating");

  await User.collection.updateOne(
    { _id: applicantId, isBanned: { $ne: true } },
    { $set: { sellerStatus: "pending" } }
  );
  await recordAudit(adminId, "application.reconsider", "application", String(updated._id));
  return (await enrichApplications([updated]))[0];
};

const adminUserProjection = {
  name: 1,
  email: 1,
  role: 1,
  sellerStatus: 1,
  isBanned: 1,
  profileImage: 1,
  image: 1,
  phone: 1,
  address: 1,
  businessName: 1,
  businessDescription: 1,
  createdAt: 1,
};

const serializeAdminUser = (user) => ({
  id: String(user._id),
  name: user.name || "",
  email: user.email || "",
  role: user.role || "buyer",
  sellerStatus: user.sellerStatus || null,
  isBanned: user.isBanned === true,
  profileImage: user.profileImage || user.image || "",
  phone: user.phone || "",
  address: user.address || "",
  businessName: user.businessName || "",
  businessDescription: user.businessDescription || "",
  createdAt: user.createdAt || null,
});

export const listUsers = async (query) => {
  const filter = {};
  if (query.role) filter.role = query.role;
  if (query.status === "banned") filter.isBanned = true;
  if (query.status === "active") filter.isBanned = { $ne: true };
  if (query.q) {
    const pattern = new RegExp(escapeRegex(query.q), "i");
    filter.$or = [{ name: pattern }, { email: pattern }];
  }

  const { page, limit } = query;
  const [docs, total] = await Promise.all([
    User.collection
      .find(filter, { projection: adminUserProjection })
      .sort(sortFor(query))
      .skip((page - 1) * limit)
      .limit(limit)
      .toArray(),
    User.collection.countDocuments(filter),
  ]);

  return {
    users: docs.map(serializeAdminUser),
    pagination: paginationOf(page, limit, total),
  };
};

export const getUser = async (id) => {
  const user = await User.collection.findOne(
    { _id: String(id) },
    { projection: adminUserProjection }
  );
  if (!user) throw new HttpError(404, "User not found");
  return serializeAdminUser(user);
};

export const setUserBanned = async (id, adminId, isBanned) => {
  const userId = String(id);
  if (isBanned && userId === String(adminId)) {
    throw new HttpError(409, "You cannot ban your own admin account");
  }

  const target = await User.collection.findOne({ _id: userId }, { projection: { role: 1 } });
  if (!target) throw new HttpError(404, "User not found");
  if (target.role === "admin") {
    throw new HttpError(409, "Admin accounts cannot be banned or unbanned here");
  }

  const result = await User.collection.updateOne(
    { _id: userId, role: { $ne: "admin" } },
    { $set: { isBanned } }
  );
  if (!result.matchedCount) {
    throw new HttpError(409, "The target account changed and could not be updated");
  }
  await recordAudit(adminId, isBanned ? "user.ban" : "user.unban", "user", userId);
  return getUser(userId);
};

export const getUserOrders = async (id, query) => {
  const user = await User.collection.findOne(
    { _id: String(id) },
    { projection: { _id: 1 } }
  );
  if (!user) throw new HttpError(404, "User not found");

  const filter = {
    $or: [{ buyerId: toObjectId(String(id)) }, { sellerId: toObjectId(String(id)) }],
    ...dateRangeMatch(query),
  };
  const { page, limit } = query;
  const [docs, total] = await Promise.all([
    Order.find(filter).sort(sortFor(query)).skip((page - 1) * limit).limit(limit).lean(),
    Order.countDocuments(filter),
  ]);
  const ids = [...new Set(docs.flatMap((order) => [String(order.buyerId), String(order.sellerId)]))];
  const users = ids.length
    ? await User.collection.find({ _id: { $in: ids } }, { projection: { name: 1 } }).toArray()
    : [];
  const names = new Map(users.map((item) => [String(item._id), item.name]));
  return {
    orders: docs.map((order) => ({
      ...order,
      id: String(order._id),
      buyerId: String(order.buyerId),
      sellerId: String(order.sellerId),
      listingId: String(order.listingId),
      buyerName: names.get(String(order.buyerId)) || "Buyer",
      sellerName: names.get(String(order.sellerId)) || "Seller",
    })),
    pagination: paginationOf(page, limit, total),
  };
};

export const promoteUserToSeller = async (id, adminId) => {
  const userId = String(id);
  const target = await User.collection.findOne(
    { _id: userId },
    { projection: { name: 1, email: 1, role: 1, sellerStatus: 1, isBanned: 1, businessName: 1 } }
  );
  if (!target) throw new HttpError(404, "User not found");
  if (!["buyer", "user"].includes(target.role)) {
    throw new HttpError(409, "Only buyers can be promoted to sellers");
  }
  if (target.isBanned) throw new HttpError(409, "Banned users cannot be promoted");
  if (target.sellerStatus === "approved") {
    throw new HttpError(409, "This user is already an approved seller");
  }
  if (await SellerApplication.exists({ userId, status: "pending" })) {
    throw new HttpError(409, "This user already has a pending seller application");
  }

  const updated = await User.collection.findOneAndUpdate(
    {
      _id: userId,
      role: { $in: ["buyer", "user"] },
      isBanned: { $ne: true },
      sellerStatus: { $ne: "approved" },
    },
    { $set: { role: "seller", sellerStatus: "approved" } },
    { returnDocument: "after" }
  );
  if (!updated) throw new HttpError(409, "User state changed while promoting");

  const reviewedBy = isObjectId(String(adminId)) ? toObjectId(String(adminId)) : null;
  await SellerApplication.create({
    userId,
    businessName: target.businessName || `${target.name || "Marketplace"} Shop`,
    businessDescription: "Approved by administrator promotion.",
    nidOrDocument: "Admin-verified account",
    legacyRegistration: true,
    status: "approved",
    reviewedBy,
    reviewedAt: new Date(),
  });
  await recordAudit(adminId, "user.promote_seller", "user", userId, {
    previousRole: target.role,
  });
  return serializeAdminUser(updated);
};

const monthlySeries = async (model, match, extraGroupFields = {}) =>
  model.aggregate([
    { $match: match },
    {
      $group: {
        _id: { $dateToString: { format: "%Y-%m", date: "$createdAt" } },
        total: { $sum: 1 },
        ...extraGroupFields,
      },
    },
    { $sort: { _id: 1 } },
  ]);

export const getMarketplaceAnalytics = async (query = {}) => {
  const months = query.months || 12;
  const now = new Date();
  const cutoff = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (months - 1), 1));
  const rangeMatch = { createdAt: { $gte: cutoff } };
  const monthKeys = [];
  for (
    const cursor = new Date(cutoff);
    cursor <= now;
    cursor.setUTCMonth(cursor.getUTCMonth() + 1)
  ) {
    monthKeys.push(
      `${cursor.getUTCFullYear()}-${String(cursor.getUTCMonth() + 1).padStart(2, "0")}`
    );
  }
  const fillMonths = (rows, fields) => {
    const byMonth = new Map(rows.map((row) => [row._id, row]));
    return monthKeys.map((month) => {
      const row = byMonth.get(month) || { _id: month, total: 0 };
      return { ...Object.fromEntries(fields.map((field) => [field, 0])), ...row };
    });
  };
  const currentStart = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const previousStart = new Date(now.getTime() - 60 * 24 * 60 * 60 * 1000);

  const [userRows, listingRows, orderRows, paidRows, monthlyListings, monthlyOrders,
    orderDistribution, listingDistribution, currentPeriodRows, previousPeriodRows,
    verifiedRevenuePeriods] = await Promise.all([
    User.collection.aggregate([
      {
        $group: {
          _id: null,
          totalUsers: { $sum: 1 },
          buyers: {
            $sum: { $cond: [{ $in: ["$role", ["buyer", "user"]] }, 1, 0] },
          },
          sellers: { $sum: { $cond: [{ $eq: ["$role", "seller"] }, 1, 0] } },
          pendingSellers: {
            $sum: { $cond: [{ $eq: ["$sellerStatus", "pending"] }, 1, 0] },
          },
          approvedSellers: {
            $sum: {
              $cond: [
                { $and: [{ $eq: ["$role", "seller"] }, { $eq: ["$sellerStatus", "approved"] }] },
                1,
                0,
              ],
            },
          },
        },
      },
    ]).toArray(),
    Listing.aggregate([
      {
        $group: {
          _id: null,
          totalListings: { $sum: 1 },
          activeListings: {
            $sum: { $cond: [{ $in: ["$status", ["approved", "active"]] }, 1, 0] },
          },
          pendingListings: { $sum: { $cond: [{ $eq: ["$status", "pending"] }, 1, 0] } },
          rejectedListings: { $sum: { $cond: [{ $eq: ["$status", "rejected"] }, 1, 0] } },
          soldListings: { $sum: { $cond: [{ $eq: ["$status", "sold"] }, 1, 0] } },
        },
      },
    ]),
    Order.aggregate([{ $count: "totalOrders" }]),
    Payment.aggregate([
      { $match: { status: "paid" } },
      {
        $lookup: {
          from: "orders",
          localField: "orderId",
          foreignField: "_id",
          as: "order",
        },
      },
      { $unwind: "$order" },
      { $match: { "order.paymentStatus": "paid" } },
      {
        $facet: {
          totals: [
            {
              $group: {
                _id: null,
                successfulRevenue: { $sum: "$amount" },
                successfulPayments: { $sum: 1 },
              },
            },
          ],
          listings: [
            {
              $group: {
                _id: "$order.listingId",
                sellerId: { $first: "$order.sellerId" },
                unitsSold: { $sum: 1 },
                revenue: { $sum: "$amount" },
              },
            },
            { $sort: { unitsSold: -1, revenue: -1, _id: 1 } },
            { $limit: 5 },
            {
              $lookup: {
                from: "listings",
                localField: "_id",
                foreignField: "_id",
                as: "listing",
              },
            },
            { $unwind: "$listing" },
            {
              $lookup: {
                from: "users",
                let: { sellerId: { $toString: "$sellerId" } },
                pipeline: [
                  { $match: { $expr: { $eq: ["$_id", "$$sellerId"] } } },
                  { $project: { name: 1 } },
                ],
                as: "seller",
              },
            },
            { $unwind: { path: "$seller", preserveNullAndEmptyArrays: true } },
            {
              $project: {
                _id: 0,
                listingId: { $toString: "$_id" },
                title: "$listing.title",
                sellerId: { $toString: "$sellerId" },
                sellerName: { $ifNull: ["$seller.name", "Unknown seller"] },
                unitsSold: 1,
                revenue: 1,
              },
            },
          ],
          sellers: [
            {
              $group: {
                _id: "$order.sellerId",
                unitsSold: { $sum: 1 },
                revenue: { $sum: "$amount" },
              },
            },
            { $sort: { unitsSold: -1, revenue: -1, _id: 1 } },
            { $limit: 5 },
            {
              $lookup: {
                from: "users",
                let: { sellerId: { $toString: "$_id" } },
                pipeline: [
                  { $match: { $expr: { $eq: ["$_id", "$$sellerId"] } } },
                  { $project: { name: 1, email: 1 } },
                ],
                as: "seller",
              },
            },
            { $unwind: { path: "$seller", preserveNullAndEmptyArrays: true } },
            {
              $project: {
                _id: 0,
                sellerId: { $toString: "$_id" },
                name: { $ifNull: ["$seller.name", "Unknown seller"] },
                email: { $ifNull: ["$seller.email", ""] },
                unitsSold: 1,
                revenue: 1,
              },
            },
          ],
        },
      },
    ]),
    monthlySeries(Listing, rangeMatch, {
      approved: {
        $sum: { $cond: [{ $in: ["$status", ["approved", "active"]] }, 1, 0] },
      },
      rejected: { $sum: { $cond: [{ $eq: ["$status", "rejected"] }, 1, 0] } },
    }),
    monthlySeries(Order, rangeMatch, {
      completed: { $sum: { $cond: [{ $eq: ["$status", "delivered"] }, 1, 0] } },
      paid: { $sum: { $cond: [{ $eq: ["$paymentStatus", "paid"] }, 1, 0] } },
      revenue: {
        $sum: { $cond: [{ $eq: ["$paymentStatus", "paid"] }, "$amount", 0] },
      },
    }),
    Order.aggregate([
      { $match: rangeMatch },
      { $group: { _id: "$status", count: { $sum: 1 } } },
      { $sort: { count: -1 } },
    ]),
    Listing.aggregate([
      { $match: rangeMatch },
      { $group: { _id: "$status", count: { $sum: 1 } } },
      { $sort: { count: -1 } },
    ]),
    User.collection.aggregate([
      { $match: { createdAt: { $gte: currentStart } } },
      { $count: "count" },
    ]).toArray(),
    User.collection.aggregate([
      { $match: { createdAt: { $gte: previousStart, $lt: currentStart } } },
      { $count: "count" },
    ]).toArray(),
    Payment.aggregate([
      { $match: { status: "paid", createdAt: { $gte: previousStart } } },
      {
        $lookup: {
          from: "orders",
          localField: "orderId",
          foreignField: "_id",
          as: "order",
        },
      },
      { $unwind: "$order" },
      { $match: { "order.paymentStatus": "paid" } },
      {
        $group: {
          _id: { $cond: [{ $gte: ["$createdAt", currentStart] }, "current", "previous"] },
          revenue: { $sum: "$amount" },
          count: { $sum: 1 },
        },
      },
    ]),
  ]);

  const users = userRows[0] || {};
  const listings = listingRows[0] || {};
  const orders = orderRows[0] || {};
  const paid = paidRows[0] || {};
  const paymentTotals = paid.totals?.[0] || {};
  const currentRevenue = verifiedRevenuePeriods.find((row) => row._id === "current") || {};
  const previousRevenue = verifiedRevenuePeriods.find((row) => row._id === "previous") || {};

  return {
    range: { months },
    totals: {
      users: users.totalUsers || 0,
      buyers: users.buyers || 0,
      sellers: users.sellers || 0,
      pendingSellers: users.pendingSellers || 0,
      approvedSellers: users.approvedSellers || 0,
      listings: listings.totalListings || 0,
      activeListings: listings.activeListings || 0,
      pendingListings: listings.pendingListings || 0,
      rejectedListings: listings.rejectedListings || 0,
      soldListings: listings.soldListings || 0,
      orders: orders.totalOrders || 0,
      successfulRevenue: paymentTotals.successfulRevenue || 0,
      successfulPayments: paymentTotals.successfulPayments || 0,
    },
    periodComparison: {
      currentUsers: currentPeriodRows[0]?.count || 0,
      previousUsers: previousPeriodRows[0]?.count || 0,
      currentRevenue: currentRevenue.revenue || 0,
      previousRevenue: previousRevenue.revenue || 0,
      currentOrders: currentRevenue.count || 0,
    },
    monthlyListings: fillMonths(monthlyListings, ["approved", "rejected"]),
    monthlyOrders: fillMonths(monthlyOrders, ["completed", "paid", "revenue"]),
    orderStatusDistribution: orderDistribution,
    listingStatusDistribution: listingDistribution,
    topSellingListings: paid.listings || [],
    topSellingSellers: paid.sellers || [],
  };
};

export const getApplication = async (id) => {
  const application = await SellerApplication.findById(toObjectId(id)).lean();
  if (!application) throw new HttpError(404, "Seller application not found");
  return (await enrichApplications([application]))[0];
};

export const reviewApplication = async (id, adminId, status) => {
  const application = await SellerApplication.findById(toObjectId(id));
  if (!application) throw new HttpError(404, "Seller application not found");
  if (application.status !== "pending") {
    throw new HttpError(409, "Application has already been reviewed");
  }

  const applicantId = String(application.userId);
  const applicant = await User.collection.findOne({ _id: applicantId });
  if (!applicant) throw new HttpError(404, "Applicant account not found");

  // Direct seller registrations and buyer applications share this review path.
  const sellerApplicant =
    applicant.role === "seller" && applicant.sellerStatus === "pending";
  const buyerApplicant =
    ["buyer", "user"].includes(applicant.role) &&
    applicant.sellerStatus !== "approved";
  if (!sellerApplicant && !buyerApplicant) {
    throw new HttpError(409, "Applicant is not eligible for review");
  }

  const reviewedBy = isObjectId(String(adminId)) ? toObjectId(String(adminId)) : null;
  const updated = await SellerApplication.findOneAndUpdate(
    { _id: toObjectId(id), status: "pending" },
    { $set: { status, reviewedBy, reviewedAt: new Date() } },
    { returnDocument: "after", runValidators: true }
  ).lean();
  if (!updated) throw new HttpError(409, "Application has already been reviewed");

  // Approval activates seller access for either path. Rejection leaves the
  // applicant's role unchanged and sets sellerStatus to rejected, which keeps
  // approved-seller routes blocked.
  await User.collection.updateOne(
    { _id: applicantId },
    status === "approved"
      ? { $set: { role: "seller", sellerStatus: "approved" } }
      : { $set: { sellerStatus: "rejected" } }
  );
  await recordAudit(adminId, `application.${status}`, "application", String(updated._id), {
    applicantId,
  });

  return (await enrichApplications([updated]))[0];
};

/* ---------------------------- Listing moderation -------------------------- */

export const listModerationListings = async (query) => {
  const filter = dateRangeMatch(query);
  if (query.status === "active") filter.status = { $in: ["approved", "active"] };
  else if (query.status) filter.status = query.status;
  if (query.categoryId) filter.categoryId = toObjectId(query.categoryId);
  if (query.featured) filter.isFeatured = query.featured === "true";
  if (query.q) {
    const pattern = new RegExp(escapeRegex(query.q), "i");
    const [matchingUsers, matchingCategories] = await Promise.all([
      User.collection
        .find({ $or: [{ name: pattern }, { email: pattern }] }, { projection: { _id: 1 } })
        .toArray(),
      Category.find({ name: pattern }, { projection: { _id: 1 } }).lean(),
    ]);
    const sellerIds = matchingUsers.map((user) => toObjectId(String(user._id)));
    const categoryIds = matchingCategories.map((category) => category._id);
    filter.$or = [
      { title: pattern },
      { description: pattern },
      ...(sellerIds.length ? [{ sellerId: { $in: sellerIds } }] : []),
      ...(categoryIds.length ? [{ categoryId: { $in: categoryIds } }] : []),
    ];
  }
  const { docs, total, pagination } = await paginate(
    Listing,
    filter,
    query,
    sortFor(query)
  );
  return {
    listings: await enrichListings(docs),
    pagination,
  };
};

export const getModerationListing = async (id) => {
  const listing = await Listing.findById(toObjectId(id)).lean();
  if (!listing) throw new HttpError(404, "Listing not found");
  return (await enrichListings([listing]))[0];
};

export const reviewListing = async (id, status, adminId) => {
  const updated = await Listing.findOneAndUpdate(
    { _id: toObjectId(id), status: "pending" },
    {
      $set: { status, ...(status === "rejected" ? { isFeatured: false } : {}) },
    },
    { returnDocument: "after", runValidators: true }
  ).lean();

  if (!updated) {
    const existing = await Listing.findById(toObjectId(id)).lean();
    if (!existing) throw new HttpError(404, "Listing not found");
    throw new HttpError(409, "Only pending listings can be reviewed");
  }
  await recordAudit(adminId, `listing.${status}`, "listing", String(updated._id));
  return (await enrichListings([updated]))[0];
};

const ADMIN_LISTING_TRANSITIONS = {
  pending: ["approved", "rejected"],
  approved: ["rejected"],
  active: ["rejected"],
  rejected: ["approved", "pending"],
  sold: [],
};

export const updateListingStatus = async (id, status, adminId) => {
  const listing = await Listing.findById(toObjectId(id)).lean();
  if (!listing) throw new HttpError(404, "Listing not found");
  if (!ADMIN_LISTING_TRANSITIONS[listing.status]?.includes(status)) {
    throw new HttpError(409, `A ${listing.status} listing cannot be moved to ${status}`);
  }
  if (listing.reservedOrderId && status !== listing.status) {
    throw new HttpError(409, "This listing is reserved by an open checkout");
  }

  const updated = await Listing.findOneAndUpdate(
    { _id: toObjectId(id), status: listing.status },
    {
      $set: { status, ...(status === "rejected" ? { isFeatured: false } : {}) },
    },
    { returnDocument: "after", runValidators: true }
  ).lean();
  if (!updated) throw new HttpError(409, "Listing status changed while updating");
  await recordAudit(adminId, "listing.status", "listing", String(updated._id), {
    from: listing.status,
    to: status,
  });
  return (await enrichListings([updated]))[0];
};

export const setListingFeatured = async (id, isFeatured, adminId) => {
  const updated = await Listing.findOneAndUpdate(
    {
      _id: toObjectId(id),
      status: { $in: ["approved", "active"] },
    },
    { $set: { isFeatured } },
    { returnDocument: "after", runValidators: true }
  ).lean();
  if (!updated) {
    const existing = await Listing.findById(toObjectId(id)).lean();
    if (!existing) throw new HttpError(404, "Listing not found");
    throw new HttpError(409, "Only active listings can be featured");
  }
  await recordAudit(adminId, "listing.featured", "listing", String(updated._id), {
    isFeatured,
  });
  return (await enrichListings([updated]))[0];
};

/* ------------------------------- Orders ----------------------------------- */

const orderEnrichment = async (orders) => {
  const ids = [...new Set(orders.flatMap((order) => [
    String(order.buyerId), String(order.sellerId),
  ]))];
  const users = ids.length
    ? await User.collection
        .find({ _id: { $in: ids } }, { projection: { name: 1, email: 1, profileImage: 1 } })
        .toArray()
    : [];
  const userMap = new Map(users.map((user) => [String(user._id), user]));
  const orderIds = orders.map((order) => order._id);
  const payments = orderIds.length
    ? await Payment.find({ orderId: { $in: orderIds } }).lean()
    : [];
  const paymentMap = new Map(payments.map((payment) => [String(payment.orderId), payment]));

  return orders.map((order) => {
    const buyer = userMap.get(String(order.buyerId));
    const seller = userMap.get(String(order.sellerId));
    const payment = paymentMap.get(String(order._id));
    return {
      ...order,
      id: String(order._id),
      buyerId: String(order.buyerId),
      sellerId: String(order.sellerId),
      listingId: String(order.listingId),
      buyer: {
        id: String(order.buyerId),
        name: buyer?.name || "Buyer",
        email: buyer?.email || "",
        profileImage: buyer?.profileImage || "",
      },
      seller: {
        id: String(order.sellerId),
        name: seller?.name || "Seller",
        email: seller?.email || "",
        profileImage: seller?.profileImage || "",
      },
      payment: payment
        ? {
            id: String(payment._id),
            transactionId: payment.transactionId,
            amount: payment.amount,
            method: payment.method,
            status: payment.status,
            createdAt: payment.createdAt,
          }
        : null,
    };
  });
};

const searchIdsByUser = async (pattern) => {
  const users = await User.collection
    .find({ $or: [{ name: pattern }, { email: pattern }] }, { projection: { _id: 1 } })
    .toArray();
  return users.map((user) => toObjectId(String(user._id)));
};

export const listAdminOrders = async (query) => {
  const filter = dateRangeMatch(query);
  if (query.status) filter.status = query.status;
  if (query.paymentStatus) filter.paymentStatus = query.paymentStatus;
  if (query.q) {
    const pattern = new RegExp(escapeRegex(query.q), "i");
    const userIds = await searchIdsByUser(pattern);
    const clauses = [
      { listingTitle: pattern },
      { _id: { $in: isObjectId(query.q) ? [toObjectId(query.q)] : [] } },
    ];
    if (userIds.length) {
      clauses.push({ buyerId: { $in: userIds } }, { sellerId: { $in: userIds } });
    }
    filter.$or = clauses;
  }

  const { page, limit } = query;
  const [docs, total] = await Promise.all([
    Order.find(filter).sort(sortFor(query)).skip((page - 1) * limit).limit(limit).lean(),
    Order.countDocuments(filter),
  ]);
  return {
    orders: await orderEnrichment(docs),
    pagination: paginationOf(page, limit, total),
  };
};

export const getAdminOrder = async (id) => {
  const order = await Order.findById(toObjectId(id)).lean();
  if (!order) throw new HttpError(404, "Order not found");
  return (await orderEnrichment([order]))[0];
};

const ADMIN_ORDER_TRANSITIONS = {
  pending: ["cancelled"],
  confirmed: ["shipped"],
  shipped: ["delivered"],
  delivered: [],
  cancelled: [],
  refunded: [],
};

export const updateAdminOrderStatus = async (id, status, adminId, ordersService) => {
  const order = await Order.findById(toObjectId(id)).lean();
  if (!order) throw new HttpError(404, "Order not found");
  if (!ADMIN_ORDER_TRANSITIONS[order.status]?.includes(status)) {
    throw new HttpError(409, `An ${order.status} order cannot be moved to ${status}`);
  }

  if (status === "cancelled") {
    if (order.paymentStatus !== "unpaid") {
      throw new HttpError(409, "Paid orders must be refunded through the payment provider");
    }
    const updated = await ordersService.cancelBuyerCheckout(String(order._id), String(order.buyerId));
    if (!updated) throw new HttpError(409, "Order could not be cancelled");
    await recordAudit(adminId, "order.cancel", "order", String(order._id));
    return getAdminOrder(String(order._id));
  }

  // Fulfilment transitions require a verified paid payment.
  const payment = await Payment.findOne({
    orderId: order._id,
    status: "paid",
  }).lean();
  if (order.paymentStatus !== "paid" || !payment) {
    throw new HttpError(409, "Only paid orders can progress through fulfilment");
  }
  const expectedStatus = status === "shipped" ? "confirmed" : "shipped";
  const updated = await Order.findOneAndUpdate(
    { _id: order._id, status: expectedStatus, paymentStatus: "paid" },
    { $set: { status } },
    { returnDocument: "after", runValidators: true }
  ).lean();
  if (!updated) throw new HttpError(409, "Order status changed while updating");
  await recordAudit(adminId, "order.status", "order", String(order._id), {
    from: order.status,
    to: status,
  });
  return getAdminOrder(String(order._id));
};

export const refundAdminOrder = async (id, adminId, ordersService) => {
  const updated = await ordersService.refundAdminOrder(String(id), adminId);
  if (!updated) throw new HttpError(404, "Order not found");
  await recordAudit(adminId, "order.refund", "order", String(id));
  return getAdminOrder(String(id));
};

/* ----------------------------- Transactions ------------------------------- */

const transactionQuery = (query) => {
  const filter = dateRangeMatch(query);
  if (query.status) filter.status = query.status;
  if (query.method) filter.method = query.method;
  return filter;
};

const transactionPeopleStages = () => [
  {
    $lookup: {
      from: "users",
      let: { buyerId: { $toString: "$order.buyerId" }, sellerId: { $toString: "$order.sellerId" } },
      pipeline: [
        {
          $match: {
            $expr: {
              $or: [{ $eq: ["$_id", "$$buyerId"] }, { $eq: ["$_id", "$$sellerId"] }],
            },
          },
        },
        { $project: { name: 1 } },
      ],
      as: "people",
    },
  },
  {
    $addFields: {
      buyerName: {
        $let: {
          vars: {
            found: {
              $first: {
                $filter: {
                  input: "$people",
                  as: "person",
                  cond: { $eq: ["$$person._id", { $toString: "$order.buyerId" }] },
                },
              },
            },
          },
          in: { $ifNull: ["$$found.name", null] },
        },
      },
      sellerName: {
        $let: {
          vars: {
            found: {
              $first: {
                $filter: {
                  input: "$people",
                  as: "person",
                  cond: { $eq: ["$$person._id", { $toString: "$order.sellerId" }] },
                },
              },
            },
          },
          in: { $ifNull: ["$$found.name", null] },
        },
      },
    },
  },
  { $project: { people: 0 } },
];

const buildTransactionPipeline = async (query) => {
  const match = transactionQuery(query);
  const pipeline = [
    { $match: match },
    {
      $lookup: {
        from: "orders",
        localField: "orderId",
        foreignField: "_id",
        as: "order",
      },
    },
    { $unwind: { path: "$order", preserveNullAndEmptyArrays: true } },
  ];

  if (query.q) {
    const pattern = escapeRegex(query.q);
    const userIds = await searchIdsByUser(new RegExp(pattern, "i"));
    const objectIds = isObjectId(query.q) ? [toObjectId(query.q)] : [];
    pipeline.push({
      $match: {
        $or: [
          { transactionId: { $regex: pattern, $options: "i" } },
          { method: { $regex: pattern, $options: "i" } },
          { "order.listingTitle": { $regex: pattern, $options: "i" } },
          { _id: { $in: objectIds } },
          { orderId: { $in: objectIds } },
          ...(userIds.length
            ? [{ "order.buyerId": { $in: userIds } }, { "order.sellerId": { $in: userIds } }]
            : []),
        ],
      },
    });
  }
  return pipeline;
};

const serializeTransaction = (row) => ({
  id: String(row._id),
  orderId: row.order ? String(row.order._id) : String(row.orderId),
  transactionId: row.transactionId,
  amount: row.amount,
  method: row.method,
  status: row.status,
  createdAt: row.createdAt,
  buyer: {
    id: row.order ? String(row.order.buyerId) : "",
    name: row.buyerName || "Buyer",
  },
  seller: {
    id: row.order ? String(row.order.sellerId) : "",
    name: row.sellerName || "Seller",
  },
  listingTitle: row.order?.listingTitle || "",
});

export const listTransactions = async (query) => {
  const enrichedPipeline = [
    ...(await buildTransactionPipeline(query)),
    ...transactionPeopleStages(),
  ];

  const [rows, methods, revenueRows, totalRows] = await Promise.all([
    Payment.aggregate([
      ...enrichedPipeline,
      { $sort: sortFor(query, { createdAt: -1, _id: 1 }) },
      { $skip: (query.page - 1) * query.limit },
      { $limit: query.limit },
    ]),
    Payment.distinct("method"),
    Payment.aggregate([
      ...enrichedPipeline,
      {
        $match: {
          status: "paid",
          "order.paymentStatus": "paid",
        },
      },
      {
        $group: {
          _id: null,
          totalRevenue: { $sum: "$amount" },
          count: { $sum: 1 },
        },
      },
    ]),
    Payment.aggregate([...enrichedPipeline, { $count: "total" }]),
  ]);

  const total = totalRows[0]?.total || 0;

  return {
    transactions: rows.map(serializeTransaction),
    pagination: paginationOf(query.page, query.limit, total),
    summary: {
      totalRevenue: revenueRows[0]?.totalRevenue || 0,
      verifiedPayments: revenueRows[0]?.count || 0,
      totalRecords: total,
    },
    methods: methods.sort(),
  };
};

export const exportTransactionsCsv = async (query) => {
  const rows = await Payment.aggregate([
    ...(await buildTransactionPipeline(query)),
    ...transactionPeopleStages(),
    { $sort: { createdAt: -1 } },
  ]);

  const escapeCsv = (value) => `"${String(value ?? "").replace(/"/g, '""')}"`;
  const header = [
    "Transaction ID", "Order ID", "Buyer", "Seller", "Amount",
    "Payment Method", "Status", "Date",
  ];
  const lines = [header.map(escapeCsv).join(",")];
  for (const row of rows) {
    const item = serializeTransaction(row);
    lines.push([
      item.transactionId,
      item.orderId,
      item.buyer.name,
      item.seller.name,
      item.amount,
      item.method,
      item.status,
      new Date(item.createdAt).toISOString(),
    ].map(escapeCsv).join(","));
  }
  return lines.join("\r\n");
};

/* -------------------------------- Reviews --------------------------------- */

export const listAdminReviews = async (query) => {
  const filter = dateRangeMatch(query);
  if (query.rating) filter.rating = query.rating;
  if (query.q) {
    const pattern = new RegExp(escapeRegex(query.q), "i");
    const userIds = await searchIdsByUser(pattern);
    const [listings, orders] = await Promise.all([
      Listing.find({ title: pattern }, { projection: { _id: 1 } }).lean(),
      Order.find({ listingTitle: pattern }, { projection: { _id: 1 } }).lean(),
    ]);
    const clauses = [
      { comment: pattern },
      { _id: { $in: isObjectId(query.q) ? [toObjectId(query.q)] : [] } },
    ];
    if (userIds.length) clauses.push({ reviewerId: { $in: userIds } }, { sellerId: { $in: userIds } });
    if (listings.length) clauses.push({ listingId: { $in: listings.map((l) => l._id) } });
    if (orders.length) clauses.push({ orderId: { $in: orders.map((o) => o._id) } });
    filter.$or = clauses;
  }

  const { page, limit } = query;
  const [docs, total] = await Promise.all([
    Review.find(filter).sort(sortFor(query)).skip((page - 1) * limit).limit(limit).lean(),
    Review.countDocuments(filter),
  ]);

  const ids = [...new Set(docs.flatMap((review) => [
    String(review.reviewerId), String(review.sellerId), String(review.listingId),
  ]))];
  const [users, listings] = await Promise.all([
    ids.length
      ? User.collection
          .find({ _id: { $in: ids } }, { projection: { name: 1, email: 1, profileImage: 1 } })
          .toArray()
      : [],
    docs.length
      ? Listing.find({ _id: { $in: docs.map((r) => r.listingId) } })
          .select("title images")
          .lean()
      : [],
  ]);
  const userMap = new Map(users.map((user) => [String(user._id), user]));
  const listingMap = new Map(listings.map((listing) => [String(listing._id), listing]));

  return {
    reviews: docs.map((review) => {
      const reviewer = userMap.get(String(review.reviewerId));
      const listing = listingMap.get(String(review.listingId));
      return {
        ...review,
        id: String(review._id),
        reviewerId: String(review.reviewerId),
        sellerId: String(review.sellerId),
        listingId: String(review.listingId),
        orderId: String(review.orderId),
        reviewer: {
          id: String(review.reviewerId),
          name: reviewer?.name || "Buyer",
          email: reviewer?.email || "",
          profileImage: reviewer?.profileImage || "",
        },
        sellerName: userMap.get(String(review.sellerId))?.name || "Seller",
        listing: {
          id: String(review.listingId),
          title: listing?.title || "Listing",
          image: listing?.images?.[0] || "",
        },
      };
    }),
    pagination: paginationOf(page, limit, total),
  };
};

export const deleteAdminReview = async (id, adminId) => {
  const deleted = await Review.findByIdAndDelete(toObjectId(id)).lean();
  if (!deleted) throw new HttpError(404, "Review not found");
  await recordAudit(adminId, "review.delete", "review", String(deleted._id), {
    listingId: String(deleted.listingId),
    rating: deleted.rating,
  });
  return { id: String(deleted._id) };
};

/* ------------------------- Notifications & audit -------------------------- */

export const getAdminNotifications = async () => {
  const [pendingApplications, pendingListings, pendingOrders, failedPayments, recentOrders] =
    await Promise.all([
      SellerApplication.countDocuments({ status: "pending" }),
      Listing.countDocuments({ status: "pending" }),
      Order.countDocuments({ status: "pending", paymentStatus: "unpaid" }),
      Payment.countDocuments({ status: "failed" }),
      Order.find({ status: "pending", paymentStatus: "unpaid" })
        .sort({ createdAt: -1 })
        .limit(3)
        .select("listingTitle amount createdAt")
        .lean(),
    ]);

  const items = [];
  if (pendingApplications > 0) {
    items.push({
      id: "pending-applications",
      title: `${pendingApplications} seller ${pendingApplications === 1 ? "application" : "applications"} awaiting review`,
      href: "/dashboard/admin/sellers",
      tone: "warning",
    });
  }
  if (pendingListings > 0) {
    items.push({
      id: "pending-listings",
      title: `${pendingListings} listing${pendingListings === 1 ? "" : "s"} awaiting moderation`,
      href: "/dashboard/admin/listings",
      tone: "info",
    });
  }
  if (pendingOrders > 0) {
    items.push({
      id: "pending-orders",
      title: `${pendingOrders} unpaid order${pendingOrders === 1 ? "" : "s"} pending checkout`,
      href: "/dashboard/admin/orders",
      tone: "secondary",
    });
  }
  if (failedPayments > 0) {
    items.push({
      id: "failed-payments",
      title: `${failedPayments} failed payment${failedPayments === 1 ? "" : "s"} recorded`,
      href: "/dashboard/admin/transactions",
      tone: "destructive",
    });
  }
  for (const order of recentOrders) {
    items.push({
      id: `order-${order._id}`,
      title: `Checkout pending: ${order.listingTitle}`,
      detail: `${formatSimpleAmount(order.amount)} · ${new Date(order.createdAt).toLocaleDateString("en-US")}`,
      href: `/dashboard/admin/orders`,
      tone: "outline",
    });
  }

  return {
    counts: {
      pendingApplications,
      pendingListings,
      pendingOrders,
      failedPayments,
      total: pendingApplications + pendingListings + pendingOrders,
    },
    items,
  };
};

const formatSimpleAmount = (value) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 })
    .format(Number(value || 0));

export const getAuditLogs = async (query = {}) => {
  const filter = {};
  if (query.targetType) filter.targetType = query.targetType;
  const [docs, total] = await Promise.all([
    AdminAuditLog.find(filter)
      .sort({ createdAt: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .lean(),
    AdminAuditLog.countDocuments(filter),
  ]);
  return {
    logs: docs.map((log) => ({ ...log, id: String(log._id) })),
    pagination: paginationOf(query.page, query.limit, total),
  };
};
