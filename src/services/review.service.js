import { Listing } from "../models/Listing.js";
import { Order } from "../models/Order.js";
import { Review } from "../models/Review.js";
import { User } from "../models/User.js";
import { HttpError } from "../utils/http-error.js";
import { toObjectId } from "../utils/objectId.js";

const shapeReview = (review, reviewerName) => ({
  ...review,
  id: String(review._id),
  orderId: String(review.orderId),
  listingId: String(review.listingId),
  sellerId: String(review.sellerId),
  reviewer: {
    id: String(review.reviewerId),
    name: reviewerName || "Buyer",
  },
});

const ratingSummary = async (filter) => {
  const [result] = await Review.aggregate([
    { $match: filter },
    { $group: { _id: null, average: { $avg: "$rating" }, count: { $sum: 1 } } },
  ]);
  return {
    average: result ? Math.round(result.average * 10) / 10 : null,
    count: result?.count || 0,
  };
};

export const getListingReviews = async (listingId) => {
  const listing = await Listing.findOne({
    _id: toObjectId(listingId),
    status: { $in: ["approved", "sold"] },
  })
    .select("sellerId")
    .lean();
  if (!listing) return null;

  const [reviews, listingRating, sellerRating] = await Promise.all([
    Review.find({ listingId: listing._id }).sort({ createdAt: -1 }).limit(50).lean(),
    ratingSummary({ listingId: listing._id }),
    ratingSummary({ sellerId: listing.sellerId }),
  ]);

  const reviewerIds = [...new Set(reviews.map((review) => String(review.reviewerId)))];
  const reviewers = reviewerIds.length
    ? await User.collection
        .find({ _id: { $in: reviewerIds } }, { projection: { name: 1 } })
        .toArray()
    : [];
  const names = new Map(reviewers.map((user) => [String(user._id), user.name]));

  return {
    reviews: reviews.map((review) => shapeReview(review, names.get(String(review.reviewerId)))),
    listingRating,
    sellerRating,
  };
};

export const getBuyerOrderReview = async (orderId, buyerId) => {
  const order = await Order.findOne({
    _id: toObjectId(orderId),
    buyerId: toObjectId(buyerId),
  }).lean();
  if (!order) return null;

  const review = await Review.findOne({ orderId: order._id }).lean();
  const completed = order.status === "delivered" && order.paymentStatus === "paid";
  let reviewerName = null;
  if (review) {
    const reviewer = await User.collection.findOne(
      { _id: String(review.reviewerId) },
      { projection: { name: 1 } }
    );
    reviewerName = reviewer?.name;
  }

  return {
    eligible: completed && !review,
    review: review ? shapeReview(review, reviewerName) : null,
  };
};

export const createBuyerOrderReview = async (orderId, buyerId, data) => {
  const order = await Order.findOne({
    _id: toObjectId(orderId),
    buyerId: toObjectId(buyerId),
  });
  if (!order) return null;
  if (order.status !== "delivered" || order.paymentStatus !== "paid") {
    throw new HttpError(409, "Only paid, delivered orders can be reviewed");
  }
  if (await Review.exists({ orderId: order._id })) {
    throw new HttpError(409, "This order has already been reviewed");
  }

  try {
    const review = await Review.create({
      orderId: order._id,
      reviewerId: toObjectId(buyerId),
      sellerId: order.sellerId,
      listingId: order.listingId,
      rating: data.rating,
      comment: data.comment,
    });
    return shapeReview(review.toObject(), "Buyer");
  } catch (error) {
    if (error?.code === 11000) {
      throw new HttpError(409, "This order has already been reviewed");
    }
    throw error;
  }
};

export const reviewService = {
  getListingReviews,
  getBuyerOrderReview,
  createBuyerOrderReview,
};
