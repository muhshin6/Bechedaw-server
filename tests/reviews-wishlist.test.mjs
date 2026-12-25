import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { MongoMemoryServer } from "mongodb-memory-server";

process.env.MONGODB_URI ||= "mongodb://127.0.0.1:27017/reviews_wishlist_test";
process.env.BETTER_AUTH_SECRET ||= "test-only-secret-at-least-32-characters-long";
process.env.BETTER_AUTH_URL ||= "http://localhost:5000";
process.env.CLIENT_URL ||= "http://localhost:3000";

let mongod, server, base, db, User, Category, Listing, Order, Review, toObjectId;
let buyerId, buyerCookie, otherBuyerCookie, sellerCookie, listingOneId, listingTwoId;
let deliveredOrderId, shippedOrderId, otherDeliveredOrderId;

const json = async (res) => {
  const text = await res.text();
  try { return JSON.parse(text); } catch { return text; }
};

const cookies = (res) => (res.headers.getSetCookie?.() ?? [])
  .map((value) => value.split(";")[0]).join("; ");

const request = (path, { method = "GET", body, cookie } = {}) => fetch(`${base}${path}`, {
  method,
  headers: {
    origin: "http://localhost:3000",
    ...(body ? { "content-type": "application/json" } : {}),
    ...(cookie ? { cookie } : {}),
  },
  body: body ? JSON.stringify(body) : undefined,
});

const signUp = async (name, accountType) => {
  const res = await request("/api/auth/sign-up/email", {
    method: "POST",
    body: {
      name,
      email: `${name}-${Math.random().toString(36).slice(2)}@example.com`,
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
  const data = await json(res.clone());
  return { id: data.user.id, cookie: cookies(res) };
};

const createOrder = (buyerId, sellerId, listingId, status) => Order.create({
  buyerId: toObjectId(buyerId),
  sellerId: toObjectId(sellerId),
  listingId: toObjectId(listingId),
  amount: 20,
  status,
  paymentStatus: "paid",
  shippingAddress: "20 Example Road, Dhaka 1205",
  listingTitle: "Review test item",
});

before(async () => {
  mongod = await MongoMemoryServer.create({ instance: { dbName: "reviews_wishlist_test" } });
  process.env.MONGODB_URI = mongod.getUri("reviews_wishlist_test");
  db = await import("../src/config/db.js");
  const authConfig = await import("../src/config/betterAuth.js");
  const appModule = await import("../src/app.js");
  ({ toObjectId } = await import("../src/utils/objectId.js"));
  User = (await import("../src/models/User.js")).User;
  Category = (await import("../src/models/Category.js")).Category;
  Listing = (await import("../src/models/Listing.js")).Listing;
  Order = (await import("../src/models/Order.js")).Order;
  Review = (await import("../src/models/Review.js")).Review;

  await db.connectDB();
  const auth = authConfig.createAuth(db.getDb());
  const app = appModule.createApp(auth);
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;

  const buyer = await signUp("reviewbuyer");
  const otherBuyer = await signUp("reviewotherbuyer");
  const seller = await signUp("reviewseller", "sell");
  buyerCookie = buyer.cookie;
  buyerId = buyer.id;
  otherBuyerCookie = otherBuyer.cookie;
  sellerCookie = seller.cookie;
  await User.collection.updateOne({ _id: seller.id }, { $set: { sellerStatus: "approved" } });

  const category = await Category.create({ name: "Review tests", description: "Review and wishlist tests" });
  const makeListing = (title) => Listing.create({
    title,
    description: "A marketplace item for review tests.",
    images: [],
    price: 20,
    categoryId: category._id,
    condition: "used",
    location: "Dhaka",
    sellerId: toObjectId(seller.id),
    status: "approved",
  });
  listingOneId = String((await makeListing("Reviewed listing one"))._id);
  listingTwoId = String((await makeListing("Reviewed listing two"))._id);
  const delivered = await createOrder(buyer.id, seller.id, listingOneId, "delivered");
  const shipped = await createOrder(buyer.id, seller.id, listingTwoId, "shipped");
  const otherDelivered = await createOrder(otherBuyer.id, seller.id, listingTwoId, "delivered");
  deliveredOrderId = String(delivered._id);
  shippedOrderId = String(shipped._id);
  otherDeliveredOrderId = String(otherDelivered._id);
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (db) await db.disconnectDB();
  if (mongod) await mongod.stop();
});

test("buyers may review only their paid delivered orders and only once", async () => {
  const ineligible = await request(`/api/buyer/orders/${shippedOrderId}/review`, { cookie: buyerCookie });
  assert.equal(ineligible.status, 200);
  assert.equal((await json(ineligible)).eligible, false);

  const wrongOwner = await request(`/api/buyer/orders/${deliveredOrderId}/review`, { cookie: otherBuyerCookie });
  assert.equal(wrongOwner.status, 404);
  const sellerDenied = await request(`/api/buyer/orders/${deliveredOrderId}/review`, { cookie: sellerCookie });
  assert.equal(sellerDenied.status, 403);

  const invalidRange = await request(`/api/buyer/orders/${deliveredOrderId}/review`, {
    method: "POST", cookie: buyerCookie, body: { rating: 6, comment: "Too high" },
  });
  assert.equal(invalidRange.status, 400);
  const invalidInteger = await request(`/api/buyer/orders/${deliveredOrderId}/review`, {
    method: "POST", cookie: buyerCookie, body: { rating: 3.5 },
  });
  assert.equal(invalidInteger.status, 400);

  const created = await request(`/api/buyer/orders/${deliveredOrderId}/review`, {
    method: "POST", cookie: buyerCookie,
    body: { rating: 5, comment: "Item matched its description.", reviewerId: "someone-else", sellerId: "wrong" },
  });
  assert.equal(created.status, 201, JSON.stringify(await json(created.clone())));
  assert.equal((await json(created)).review.rating, 5);
  assert.equal(await Review.countDocuments({ orderId: deliveredOrderId }), 1);

  const duplicate = await request(`/api/buyer/orders/${deliveredOrderId}/review`, {
    method: "POST", cookie: buyerCookie, body: { rating: 4 },
  });
  assert.equal(duplicate.status, 409);

  const otherReview = await request(`/api/buyer/orders/${otherDeliveredOrderId}/review`, {
    method: "POST", cookie: otherBuyerCookie, body: { rating: 3 },
  });
  assert.equal(otherReview.status, 201);
});

test("public listing reviews include listing and seller averages", async () => {
  const listingResult = await request(`/api/listings/${listingOneId}/reviews`);
  assert.equal(listingResult.status, 200);
  const first = await json(listingResult);
  assert.equal(first.listingRating.average, 5);
  assert.equal(first.listingRating.count, 1);
  assert.equal(first.sellerRating.average, 4);
  assert.equal(first.sellerRating.count, 2);
  assert.equal(first.reviews[0].reviewer.name, "reviewbuyer");
  assert.equal(first.reviews[0].comment, "Item matched its description.");
});

test("sold listings remain viewable so completed-order reviews can be displayed", async () => {
  await Listing.updateOne({ _id: toObjectId(listingOneId) }, { $set: { status: "sold" } });
  const listing = await request(`/api/listings/${listingOneId}`);
  assert.equal(listing.status, 200);
  assert.equal((await json(listing)).listing.status, "sold");
  const reviews = await request(`/api/listings/${listingOneId}/reviews`);
  assert.equal(reviews.status, 200);
  await Listing.updateOne({ _id: toObjectId(listingOneId) }, { $set: { status: "approved" } });
});

test("buyers can add, view and remove wishlist items; other roles are denied", async () => {
  const anonymous = await request("/api/buyer/wishlist");
  assert.equal(anonymous.status, 401);
  const sellerDenied = await request("/api/buyer/wishlist", { cookie: sellerCookie });
  assert.equal(sellerDenied.status, 403);

  const added = await request(`/api/buyer/wishlist/${listingOneId}`, {
    method: "POST", cookie: buyerCookie,
  });
  assert.equal(added.status, 200);
  const duplicateAdd = await request(`/api/buyer/wishlist/${listingOneId}`, {
    method: "POST", cookie: buyerCookie,
  });
  assert.equal(duplicateAdd.status, 200);
  await request(`/api/buyer/wishlist/${listingTwoId}`, { method: "POST", cookie: buyerCookie });

  const wishlist = await request("/api/buyer/wishlist", { cookie: buyerCookie });
  assert.equal(wishlist.status, 200);
  assert.deepEqual((await json(wishlist)).listings.map((item) => item.id).sort(), [listingOneId, listingTwoId].sort());
  assert.equal(await User.collection.countDocuments({ _id: buyerId, wishlist: toObjectId(listingOneId) }), 1);

  const removed = await request(`/api/buyer/wishlist/${listingOneId}`, { method: "DELETE", cookie: buyerCookie });
  assert.equal(removed.status, 200);
  const afterRemove = await request("/api/buyer/wishlist", { cookie: buyerCookie });
  assert.deepEqual((await json(afterRemove)).listings.map((item) => item.id), [listingTwoId]);
});
