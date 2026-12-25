import { z } from "zod";

const objectId = z
  .string()
  .regex(/^[0-9a-fA-F]{24}$/, "Invalid ObjectId");

const condition = z.enum(["new", "like-new", "used", "refurbished"]);

export const isSafeImageUrl = (value) => {
  if (typeof value !== "string" || !value.trim()) return false;
  try {
    const parsed = new URL(value);
    return (
      parsed.protocol === "https:" &&
      Boolean(parsed.hostname) &&
      !parsed.username &&
      !parsed.password
    );
  } catch {
    return false;
  }
};

const image = z
  .string()
  .trim()
  .max(2048, "Image URL is too long")
  .url("Must be a valid URL")
  .refine(isSafeImageUrl, "Image URL must use HTTPS without credentials");

export const idParamSchema = z.object({ id: objectId });

const listingFields = {
  title: z.string().trim().min(3, "Title must be at least 3 characters").max(120),
  description: z.string().trim().max(2000),
  images: z.array(image).max(10, "At most 10 images"),
  price: z.number().positive("Price must be greater than 0"),
  categoryId: objectId,
  condition,
  location: z.string().trim().max(120),
};

export const createListingSchema = z.object({
  ...listingFields,
  description: listingFields.description.default(""),
  images: listingFields.images.default([]),
  location: listingFields.location.default(""),
});

export const uploadImageSchema = z.object({
  image: z
    .string()
    .min(1)
    .max(7_000_000)
    .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/),
  name: z.string().trim().max(120).optional(),
});

const profileFields = {
  name: z.string().trim().min(2, "Name must be at least 2 characters").max(80),
  profileImage: z.union([z.literal(""), image]),
  phone: z.string().trim().max(30),
  address: z.string().trim().max(300),
};

export const updateProfileSchema = z
  .object(profileFields)
  .partial()
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one field must be provided",
  });

export const updateSellerProfileSchema = z
  .object({
    ...profileFields,
    businessName: z.union([
      z.literal(""),
      z
        .string()
        .trim()
        .min(2, "Business name must be at least 2 characters")
        .max(120),
    ]),
    businessDescription: z.union([
      z.literal(""),
      z
        .string()
        .trim()
        .min(10, "Business description must be at least 10 characters")
        .max(2000),
    ]),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one field must be provided",
  });

export const updateListingSchema = z
  .object(listingFields)
  .partial()
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one field must be provided",
  });

const sort = z.enum([
  "newest",
  "price_asc",
  "price_desc",
  "views",
]);

export const listingQuerySchema = z
  .object({
    q: z.string().trim().max(100).optional(),
    categoryId: objectId.optional(),
    minPrice: z.coerce.number().min(0).optional(),
    maxPrice: z.coerce.number().min(0).optional(),
    condition: condition.optional(),
    location: z.string().trim().max(100).optional(),
    featured: z.enum(["true", "false"]).optional(),
    sort: sort.default("newest"),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(12),
  })
  .refine(
    (value) =>
      value.minPrice === undefined ||
      value.maxPrice === undefined ||
      value.minPrice <= value.maxPrice,
    { message: "minPrice cannot exceed maxPrice", path: ["minPrice"] }
  );

export const sellerListingQuerySchema = z.object({
  status: z.enum(["pending", "approved", "rejected", "sold", "active"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

/** Statuses a seller may move a listing to; approval decisions stay admin-only. */
export const sellerListingStatusSchema = z.object({
  status: z.enum(["sold", "approved", "pending"]),
});

/* --------------------------- Buyer application --------------------------- */

export const createSellerApplicationSchema = z.object({
  businessName: z
    .string()
    .trim()
    .min(2, "Business name must be at least 2 characters")
    .max(120),
  businessDescription: z
    .string()
    .trim()
    .min(10, "Business description must be at least 10 characters")
    .max(2000),
  nidOrDocument: z
    .string()
    .trim()
    .min(3, "NID or document must be at least 3 characters")
    .max(120),
});

/* -------------------------------- Orders -------------------------------- */

export const createOrderSchema = z.object({
  listingId: objectId,
  shippingAddress: z.string().trim().min(10).max(500),
});

export const orderQuerySchema = z.object({
  status: z.enum(["pending", "confirmed", "shipped", "delivered", "cancelled", "refunded"]).optional(),
  paymentStatus: z.enum(["unpaid", "paid", "failed", "refunded"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const updateOrderStatusSchema = z.object({
  status: z.enum(["shipped", "delivered"]),
});

export const createReviewSchema = z.object({
  rating: z.number().int().min(1).max(5),
  comment: z.string().trim().max(1000).default(""),
});

/* ----------------------------- Admin schemas ----------------------------- */

const adminPage = z.coerce.number().int().min(1).default(1);
const adminLimit = z.coerce.number().int().min(1).max(100).default(20);
const optionalText = (max) => z.string().trim().max(max);
const optionalImage = z.union([z.literal(""), image]);
const adminDate = z.string().trim().refine((value) => !Number.isNaN(new Date(value).getTime()), "Invalid date");
const adminSort = z.enum(["newest", "oldest", "name", "price_asc", "price_desc"]);

export const adminCategoryQuerySchema = z.object({
  isActive: z.enum(["true", "false"]).optional(),
  q: z.string().trim().max(100).optional(),
  page: adminPage,
  limit: adminLimit,
});

export const createCategorySchema = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters").max(80),
  description: optionalText(1000).default(""),
  image: optionalImage.default(""),
});

export const updateCategorySchema = z
  .object({
    name: z.string().trim().min(2, "Name must be at least 2 characters").max(80),
    description: optionalText(1000),
    image: optionalImage,
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one field must be provided",
  });

export const categoryStatusSchema = z.object({
  isActive: z.boolean(),
});

export const adminApplicationQuerySchema = z.object({
  status: z.enum(["pending", "approved", "rejected"]).optional(),
  q: z.string().trim().max(100).optional(),
  sort: adminSort.optional(),
  page: adminPage,
  limit: adminLimit,
});

export const adminSellerQuerySchema = z.object({
  status: z.enum(["pending", "approved", "rejected"]).optional(),
  q: z.string().trim().max(100).optional(),
  sort: adminSort.optional(),
  page: adminPage,
  limit: adminLimit,
});

export const adminSellerStatusSchema = z.object({
  status: z.enum(["rejected"]),
});

export const adminUserQuerySchema = z.object({
  role: z.enum(["admin", "buyer", "seller", "user"]).optional(),
  status: z.enum(["active", "banned"]).optional(),
  q: z.string().trim().max(100).optional(),
  sort: adminSort.optional(),
  page: adminPage,
  limit: adminLimit,
});

export const adminUserStatusSchema = z.object({
  isBanned: z.boolean(),
});

export const adminListingQuerySchema = z.object({
  status: z.enum(["pending", "approved", "rejected", "sold", "active"]).optional(),
  q: z.string().trim().max(100).optional(),
  categoryId: objectId.optional(),
  featured: z.enum(["true", "false"]).optional(),
  sort: adminSort.optional(),
  page: adminPage,
  limit: adminLimit,
});

export const adminListingStatusSchema = z.object({
  status: z.enum(["approved", "rejected", "pending"]),
});

export const adminListingFeaturedSchema = z.object({
  isFeatured: z.boolean(),
});

export const adminAnalyticsQuerySchema = z.object({
  months: z.coerce.number().int().min(1).max(24).default(12),
});

export const adminOrderQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  status: z.enum(["pending", "confirmed", "shipped", "delivered", "cancelled", "refunded"]).optional(),
  paymentStatus: z.enum(["unpaid", "paid", "failed", "refunded"]).optional(),
  from: adminDate.optional(),
  to: adminDate.optional(),
  sort: adminSort.optional(),
  page: adminPage,
  limit: adminLimit,
});

export const adminOrderStatusSchema = z.object({
  status: z.enum(["shipped", "delivered", "cancelled"]),
});

export const adminTransactionQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  status: z.enum(["pending", "paid", "failed", "refunded"]).optional(),
  method: z.string().trim().max(80).optional(),
  from: adminDate.optional(),
  to: adminDate.optional(),
  sort: adminSort.optional(),
  page: adminPage,
  limit: adminLimit,
});

export const adminAuditQuerySchema = z.object({
  targetType: z.string().trim().max(40).optional(),
  page: adminPage,
  limit: adminLimit,
});

export const adminReviewQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  rating: z.coerce.number().int().min(1).max(5).optional(),
  sort: adminSort.optional(),
  page: adminPage,
  limit: adminLimit,
});

/** Only "pending" items may transition to an approved/rejected decision. */
export const reviewSchema = z.object({
  status: z.enum(["approved", "rejected"]),
});

/* ------------------------- AI shopping assistant ------------------------- */

export const assistantQuerySchema = z.object({
  message: z
    .string()
    .trim()
    .min(2, "Question must be at least 2 characters")
    .max(500, "Question must be 500 characters or fewer"),
});

/* ------------------------------ Contact form ------------------------------ */

export const contactSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Name must be at least 2 characters")
    .max(80, "Name must be 80 characters or fewer"),
  email: z
    .string()
    .trim()
    .min(5, "Enter a valid email address")
    .max(254, "Email must be 254 characters or fewer")
    .email("Enter a valid email address"),
  message: z
    .string()
    .trim()
    .min(10, "Message must be at least 10 characters")
    .max(5000, "Message must be 5000 characters or fewer"),
});
