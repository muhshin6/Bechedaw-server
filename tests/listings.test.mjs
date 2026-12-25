import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { MongoMemoryServer } from "mongodb-memory-server";

process.env.MONGODB_URI ||= "mongodb://127.0.0.1:27017/listings_test";
process.env.BETTER_AUTH_SECRET ||= "test-only-secret-at-least-32-characters-long";
process.env.BETTER_AUTH_URL ||= "http://localhost:5000";
process.env.CLIENT_URL ||= "http://localhost:3000";

let mongod, server, base, auth, db, User, Category, Listing;
let sellerCookie, buyerCookie, pendingSellerCookie, otherCookie;
let sellerId, otherSellerId, otherListingId, categoryA, categoryB, inactiveCategory;
let pendingListingId, approvedListingId;

const json = async (res) => {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

const cookies = (res) =>
  (res.headers.getSetCookie?.() ?? [])
    .map((value) => value.split(";")[0])
    .join("; ");

const request = (path, { method = "GET", body, cookie, query } = {}) => {
  const suffix = query ? `?${new URLSearchParams(query).toString()}` : "";
  return fetch(`${base}${path}${suffix}`, {
    method,
    redirect: "manual",
    headers: {
      origin: "http://localhost:3000",
      ...(body ? { "content-type": "application/json" } : {}),
      ...(cookie ? { cookie } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
};

const signUp = async (name, accountType) => {
  const res = await request("/api/auth/sign-up/email", {
    method: "POST",
    body: {
      name,
      email: `${name}-${Date.now()}-${Math.random()}@example.com`.replace(/[^a-zA-Z0-9@._-]/g, ""),
      password: "PassWord1",
      ...(accountType ? { accountType } : {}),
      ...(accountType === "sell"
        ? {
            businessName: `${name} Shop`,
            businessDescription: `Seller registration for ${name}.`,
            nidOrDocument: `NID-${name}`,
          }
        : {}),
    },
  });
  assert.equal(res.status, 200, JSON.stringify(await json(res.clone())));
  return { cookie: cookies(res), id: (await json(res.clone())).user.id };
};

before(async () => {
  mongod = await MongoMemoryServer.create({ instance: { dbName: "listings_test" } });
  process.env.MONGODB_URI = mongod.getUri("listings_test");

  db = await import("../src/config/db.js");
  const authConfig = await import("../src/config/betterAuth.js");
  const appModule = await import("../src/app.js");
  User = (await import("../src/models/User.js")).User;
  Category = (await import("../src/models/Category.js")).Category;
  Listing = (await import("../src/models/Listing.js")).Listing;

  await db.connectDB();
  auth = authConfig.createAuth(db.getDb());
  const app = appModule.createApp(auth);
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;

  categoryA = await Category.create({ name: "Electronics" });
  categoryB = await Category.create({ name: "Furniture" });
  inactiveCategory = await Category.create({ name: "Archived", isActive: false });

  const seller = await signUp("sellerone", "sell");
  sellerCookie = seller.cookie;
  sellerId = seller.id;
  await User.collection.updateOne(
    { _id: sellerId },
    { $set: { sellerStatus: "approved" } }
  );

  const buyer = await signUp("buyerone");
  buyerCookie = buyer.cookie;

  const other = await signUp("sellertwo", "sell");
  otherSellerId = other.id;
  await User.collection.updateOne(
    { _id: otherSellerId },
    { $set: { sellerStatus: "approved" } }
  );
  otherCookie = other.cookie;

  const pending = await signUp("pendingone", "sell");
  pendingSellerCookie = pending.cookie;

  const seed = await request("/api/seller/listings", {
    method: "POST",
    cookie: otherCookie,
    body: {
      title: "Other seller item",
      description: "Not yours",
      price: 50,
      categoryId: String(categoryA._id),
      condition: "used",
      location: "Dhaka",
      images: [],
    },
  });
  assert.equal(seed.status, 201);
  otherListingId = (await json(seed)).listing.id;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (db) await db.disconnectDB();
  if (mongod) await mongod.stop();
});

const listingBody = (title, price, category = categoryA, condition = "used", location = "Dhaka") => ({
  title,
  description: `${title} description`,
  price,
  categoryId: String(category._id),
  condition,
  location,
  images: ["https://example.com/a.jpg"],
});

test("buyers and pending sellers cannot create listings", async () => {
  const buyer = await request("/api/seller/listings", {
    method: "POST",
    cookie: buyerCookie,
    body: listingBody("Buyer attempt", 10),
  });
  assert.equal(buyer.status, 403);

  const pending = await request("/api/seller/listings", {
    method: "POST",
    cookie: pendingSellerCookie,
    body: listingBody("Pending attempt", 10),
  });
  assert.equal(pending.status, 403);
});

test("approved seller creates a pending listing with server-owned identity", async () => {
  const res = await request("/api/seller/listings", {
    method: "POST",
    cookie: sellerCookie,
    body: {
      ...listingBody("First listing", 100),
      sellerId: "000000000000000000000000",
      status: "approved",
      views: 999,
    },
  });

  assert.equal(res.status, 201, JSON.stringify(await json(res.clone())));
  const { listing } = await json(res);
  pendingListingId = listing._id || listing.id;
  assert.equal(listing.status, "pending");
  assert.equal(String(listing.sellerId), sellerId);

  const publicList = await request("/api/listings");
  const publicBody = await json(publicList);
  assert.ok(
    !publicBody.listings.some((item) => item.id === pendingListingId),
    "pending listings must not be publicly visible"
  );
});

test("invalid ObjectIds, invalid categories and invalid payloads are rejected", async () => {
  const badId = await request("/api/listings/not-an-object-id");
  assert.equal(badId.status, 400);

  const badCategoryParam = await request("/api/listings/category/not-an-object-id");
  assert.equal(badCategoryParam.status, 400);

  const badSellerId = await request("/api/seller/listings/not-an-object-id", {
    cookie: sellerCookie,
  });
  assert.equal(badSellerId.status, 400);

  const badBody = await request("/api/seller/listings", {
    method: "POST",
    cookie: sellerCookie,
    body: { ...listingBody("Bad", -5), condition: "unknown" },
  });
  assert.equal(badBody.status, 400);

  const inactiveCatRes = await request("/api/seller/listings", {
    method: "POST",
    cookie: sellerCookie,
    body: listingBody("Archived item", 20, inactiveCategory),
  });
  assert.equal(inactiveCatRes.status, 400);

  const emptyPatch = await request(`/api/seller/listings/${pendingListingId}`, {
    method: "PATCH",
    cookie: sellerCookie,
    body: {},
  });
  assert.equal(emptyPatch.status, 400);
});

test("approved and sold listings appear in browse with filters, sort and pagination", async () => {
  await Listing.create({
    title: "Cheap chair",
    description: "A wooden chair",
    price: 25,
    categoryId: categoryB._id,
    condition: "new",
    location: "Sylhet",
    sellerId: otherSellerId,
    status: "approved",
  });
  await Listing.create({
    title: "Laptop",
    description: "Fast laptop",
    price: 900,
    categoryId: categoryA._id,
    condition: "like-new",
    location: "Dhaka",
    sellerId: otherSellerId,
    status: "approved",
  });
  const soldListing = await Listing.create({
    title: "Sold keyboard",
    description: "A keyboard with a completed payment",
    price: 60,
    categoryId: categoryA._id,
    condition: "used",
    location: "Dhaka",
    sellerId: otherSellerId,
    status: "sold",
  });
  await Listing.updateOne({ _id: pendingListingId }, { $set: { status: "approved" } });
  approvedListingId = pendingListingId;

  const all = await json(await request("/api/listings"));
  assert.ok(all.listings.some((item) => item.id === approvedListingId));
  const sold = all.listings.find((item) => item.id === String(soldListing._id));
  assert.equal(sold.status, "sold");
  assert.equal(sold.availabilityStatus, "sold");
  assert.ok(!all.listings.some((item) => item.id === otherListingId));
  assert.ok(all.pagination.total >= 4);

  const q = await json(await request("/api/listings", { query: { q: "laptop" } }));
  assert.equal(q.listings.length, 1);
  assert.equal(q.listings[0].title, "Laptop");

  const category = await json(
    await request("/api/listings", { query: { categoryId: String(categoryB._id) } })
  );
  assert.ok(category.listings.every((item) => item.category.id === String(categoryB._id)));

  const price = await json(
    await request("/api/listings", { query: { minPrice: 20, maxPrice: 30 } })
  );
  assert.ok(price.listings.every((item) => item.price >= 20 && item.price <= 30));

  const condition = await json(
    await request("/api/listings", { query: { condition: "new" } })
  );
  assert.ok(condition.listings.every((item) => item.condition === "new"));

  const location = await json(
    await request("/api/listings", { query: { location: "sylhet" } })
  );
  assert.ok(location.listings.every((item) => item.location === "Sylhet"));

  const sorted = await json(
    await request("/api/listings", { query: { sort: "price_asc" } })
  );
  const prices = sorted.listings.map((item) => item.price);
  assert.deepEqual(prices, [...prices].sort((a, b) => a - b));

  const page = await json(
    await request("/api/listings", { query: { page: 2, limit: 2 } })
  );
  assert.equal(page.pagination.page, 2);
  assert.equal(page.pagination.limit, 2);

  const byCategory = await json(
    await request(`/api/listings/category/${categoryA._id}`)
  );
  assert.equal(byCategory.category.name, "Electronics");
  assert.ok(byCategory.pagination.total >= 2);
  assert.ok(!byCategory.listings.some((item) => item.id === otherListingId));
});

test("public details reject pending listings and return enriched data", async () => {
  const created = await request("/api/seller/listings", {
    method: "POST",
    cookie: sellerCookie,
    body: listingBody("Still pending", 75),
  });
  const { listing: hiddenListing } = await json(created);
  const hiddenId = hiddenListing.id || hiddenListing._id;

  const hidden = await request(`/api/listings/${hiddenId}`);
  assert.equal(hidden.status, 404);

  const details = await request(`/api/listings/${approvedListingId}`);
  assert.equal(details.status, 200);
  const { listing } = await json(details);
  assert.equal(listing.category.name, "Electronics");
  assert.equal(listing.seller.name, "sellerone");
  assert.ok(listing.views >= 1);
});

test("sellers can manage only their own listings", async () => {
  const sellerListResponse = await request("/api/seller/listings", { cookie: sellerCookie });
  assert.equal(
    sellerListResponse.status,
    200,
    JSON.stringify(await json(sellerListResponse.clone()))
  );
  const sellerListBody = await json(sellerListResponse);
  assert.ok(sellerListBody.listings.every((item) => item.seller.id === sellerId));
  assert.ok(!sellerListBody.listings.some((item) => item.id === otherListingId));

  const forbiddenGet = await request(`/api/seller/listings/${otherListingId}`, {
    cookie: sellerCookie,
  });
  assert.equal(forbiddenGet.status, 404);

  const forbiddenUpdate = await request(`/api/seller/listings/${otherListingId}`, {
    method: "PATCH",
    cookie: sellerCookie,
    body: { title: "Hacked" },
  });
  assert.equal(forbiddenUpdate.status, 404);

  const forbiddenDelete = await request(`/api/seller/listings/${otherListingId}`, {
    method: "DELETE",
    cookie: sellerCookie,
  });
  assert.equal(forbiddenDelete.status, 404);

  const updated = await request(`/api/seller/listings/${approvedListingId}`, {
    method: "PATCH",
    cookie: sellerCookie,
    body: { ...listingBody("Updated title", 120), status: "pending", sellerId: "000000000000000000000000" },
  });
  assert.equal(updated.status, 200, JSON.stringify(await json(updated.clone())));
  const updatedBody = await json(updated);
  assert.equal(updatedBody.listing.title, "Updated title");
  assert.equal(updatedBody.listing.status, "approved");
  assert.equal(String(updatedBody.listing.sellerId), sellerId);

  const partialUpdate = await request(`/api/seller/listings/${approvedListingId}`, {
    method: "PATCH",
    cookie: sellerCookie,
    body: { price: 135 },
  });
  assert.equal(partialUpdate.status, 200);
  const partialBody = await json(partialUpdate);
  assert.equal(partialBody.listing.price, 135);
  assert.equal(partialBody.listing.title, "Updated title");
  assert.equal(partialBody.listing.description, "Updated title description");
  assert.deepEqual(partialBody.listing.images, ["https://example.com/a.jpg"]);

  const deleted = await request(`/api/seller/listings/${approvedListingId}`, {
    method: "DELETE",
    cookie: sellerCookie,
  });
  assert.equal(deleted.status, 200);

  const afterDelete = await request(`/api/listings/${approvedListingId}`);
  assert.equal(afterDelete.status, 404);
});

test("categories endpoint returns only active categories", async () => {
  const res = await request("/api/categories");
  assert.equal(res.status, 200);
  const { categories } = await json(res);
  assert.ok(categories.length >= 2);
  assert.ok(!categories.some((item) => item.name === "Archived"));
});
