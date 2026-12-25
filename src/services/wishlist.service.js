import { Listing } from "../models/Listing.js";
import { User } from "../models/User.js";
import { HttpError } from "../utils/http-error.js";
import { toObjectId } from "../utils/objectId.js";
import { enrichListings } from "./listing.service.js";

export const getBuyerWishlist = async (buyerId) => {
  const user = await User.collection.findOne(
    { _id: String(buyerId) },
    { projection: { wishlist: 1 } }
  );
  const ids = (user?.wishlist || []).map((id) => String(id));
  if (!ids.length) return { listings: [] };

  const docs = await Listing.find({ _id: { $in: ids.map(toObjectId) } }).lean();
  const enriched = await enrichListings(docs);
  const byId = new Map(enriched.map((listing) => [String(listing._id), listing]));
  return { listings: ids.map((id) => byId.get(id)).filter(Boolean) };
};

export const addBuyerWishlistItem = async (buyerId, listingId) => {
  const listing = await Listing.findOne({ _id: toObjectId(listingId), status: "approved" })
    .select("_id")
    .lean();
  if (!listing) throw new HttpError(404, "Approved listing not found");

  const result = await User.collection.updateOne(
    { _id: String(buyerId) },
    { $addToSet: { wishlist: toObjectId(listingId) } }
  );
  if (!result.matchedCount) throw new HttpError(404, "Buyer account not found");
  return { added: true };
};

export const removeBuyerWishlistItem = async (buyerId, listingId) => {
  const result = await User.collection.updateOne(
    { _id: String(buyerId) },
    { $pull: { wishlist: toObjectId(listingId) } }
  );
  if (!result.matchedCount) throw new HttpError(404, "Buyer account not found");
  return { removed: true };
};

export const wishlistService = {
  getBuyerWishlist,
  addBuyerWishlistItem,
  removeBuyerWishlistItem,
};
