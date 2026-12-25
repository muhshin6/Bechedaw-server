import { SellerApplication } from "../models/SellerApplication.js";
import { User } from "../models/User.js";
import { HttpError } from "../utils/http-error.js";
import { isObjectId, toObjectId } from "../utils/objectId.js";

const serialize = (application) => ({
  ...application,
  id: String(application._id),
  userId: String(application.userId),
  reviewedBy: application.reviewedBy ? String(application.reviewedBy) : null,
});

const findPendingApplication = (userRef) =>
  SellerApplication.findOne({ userId: userRef, status: "pending" }).lean();

const createPendingApplication = async (userRef, data) => {
  try {
    return await SellerApplication.create({
      ...data,
      userId: userRef,
      status: "pending",
    });
  } catch (error) {
    if (error?.code === 11000) return null;
    throw error;
  }
};

/** Creates the direct-registration application once, even if the auth after-hook retries. */
export const createRegistrationApplication = async (userId, data) => {
  if (!isObjectId(String(userId))) {
    throw new HttpError(400, "Invalid registered seller ID");
  }

  const userRef = toObjectId(String(userId));
  const pending = await findPendingApplication(userRef);
  if (pending) return serialize(pending);

  const created = await createPendingApplication(userRef, data);
  if (created) return serialize(created.toObject());

  const existing = await findPendingApplication(userRef);
  if (existing) return serialize(existing);
  throw new HttpError(409, "A pending seller application already exists");
};

/** Creates review records for pending sellers registered before applications were captured. */
export const backfillPendingSellerApplications = async () => {
  const sellers = await User.collection
    .find(
      { role: "seller", sellerStatus: "pending", isBanned: { $ne: true } },
      {
        projection: {
          _id: 1,
          name: 1,
          businessName: 1,
          businessDescription: 1,
          nidOrDocument: 1,
        },
      }
    )
    .toArray();

  let reconciled = 0;
  for (const seller of sellers) {
    if (!isObjectId(String(seller._id))) continue;

    const userRef = toObjectId(String(seller._id));
    if (await findPendingApplication(userRef)) continue;

    const textOr = (value, fallback, maxLength) => {
      const text = typeof value === "string" ? value.trim().slice(0, maxLength) : "";
      return text || fallback;
    };

    await createRegistrationApplication(seller._id, {
      businessName: textOr(seller.businessName, textOr(seller.name, "Legacy seller", 120), 120),
      businessDescription: textOr(
        seller.businessDescription,
        "Legacy seller account. Application details were not collected at registration.",
        2000
      ),
      nidOrDocument: textOr(seller.nidOrDocument, "Not provided at registration", 120),
      legacyRegistration: true,
    });
    reconciled += 1;
  }

  return reconciled;
};

/**
 * Submits an application on behalf of a signed-in buyer.
 * The applicant's role and sellerStatus are intentionally left untouched until
 * an admin reviews the application.
 */
export const createApplication = async (userId, data) => {
  if (!isObjectId(String(userId))) {
    throw new HttpError(403, "Only buyers can submit seller applications");
  }

  const applicant = await User.collection.findOne({ _id: String(userId) });
  if (!applicant || !["buyer", "user"].includes(applicant.role) || applicant.isBanned) {
    throw new HttpError(403, "Only buyers can submit seller applications");
  }

  const userRef = toObjectId(String(userId));
  const pending = await findPendingApplication(userRef);
  if (pending) {
    throw new HttpError(409, "You already have a pending seller application");
  }

  const application = await createPendingApplication(userRef, data);
  if (!application) {
    throw new HttpError(409, "You already have a pending seller application");
  }
  return serialize(application.toObject());
};

/** Most recent application for the signed-in buyer, or null. */
export const getLatestApplication = async (userId) => {
  if (!isObjectId(String(userId))) return null;
  const application = await SellerApplication.findOne({
    userId: toObjectId(String(userId)),
  })
    .sort({ createdAt: -1 })
    .lean();
  return application ? serialize(application) : null;
};

/** Deletes only the authenticated buyer's still-pending seller application. */
export const cancelCurrentApplication = async (userId) => {
  if (!isObjectId(String(userId))) {
    throw new HttpError(403, "Only buyers can cancel seller applications");
  }

  const application = await SellerApplication.findOneAndDelete({
    userId: toObjectId(String(userId)),
    status: "pending",
  }).lean();
  if (!application) throw new HttpError(404, "No pending seller application found");

  return { cancelled: true, applicationId: String(application._id) };
};
