import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import Stripe from "stripe";
import { MongoMemoryServer } from "mongodb-memory-server";

process.env.MONGODB_URI ||= "mongodb://127.0.0.1:27017/orders_test";
process.env.BETTER_AUTH_SECRET ||= "test-only-secret-at-least-32-characters-long";
process.env.BETTER_AUTH_URL ||= "http://localhost:5000";
process.env.CLIENT_URL ||= "http://localhost:3000";

let mongod, server, base, auth, db, User, Category, Listing, Order, Payment;
let buyerCookie, buyerId, otherBuyerCookie, sellerCookie, listingId, service, appServer;
let latestCheckout, nextSessionId = 1, stripeCreateCalls = 0;
let stripeExpireCalls = 0;
let failNextStripeExpire = false;
const stripeSessions = new Map();
const stripeSessionsByIdempotencyKey = new Map();
const webhookSecret = "whsec_orders_test";
const stripeSigning = new Stripe("sk_test_orders_verification");
const stripeMock = {
  checkout: {
    sessions: {
      create: async (payload, options) => {
        stripeCreateCalls += 1;
        latestCheckout = { payload, options };
        if (stripeSessionsByIdempotencyKey.has(options?.idempotencyKey)) {
          return stripeSessionsByIdempotencyKey.get(options.idempotencyKey);
        }
        const id = `cs_test_orders_${nextSessionId++}`;
        const session = {
          id,
          url: `https://checkout.stripe.test/${id}`,
          status: "open",
          payment_status: "unpaid",
          client_reference_id: payload.client_reference_id,
          metadata: payload.metadata,
          amount_total: payload.line_items[0].price_data.unit_amount,
          currency: payload.line_items[0].price_data.currency,
          expires_at: payload.expires_at,
        };
        stripeSessions.set(id, session);
        stripeSessionsByIdempotencyKey.set(options?.idempotencyKey, session);
        return session;
      },
      retrieve: async (id) => stripeSessions.get(id) || null,
      expire: async (id) => {
        stripeExpireCalls += 1;
        if (failNextStripeExpire) {
          failNextStripeExpire = false;
          throw new Error("Stripe expiration unavailable");
        }
        const session = stripeSessions.get(id);
        if (session?.status !== "open") throw new Error("Only open sessions can be expired");
        session.status = "expired";
        return session || {};
      },
    },
  },
  webhooks: stripeSigning.webhooks,
};

const json = async (res) => {
  const text = await res.text();
  try { return JSON.parse(text); } catch { return text; }
};

const cookies = (res) => (res.headers.getSetCookie?.() ?? [])
  .map((value) => value.split(";")[0]).join("; ");

const request = (path, { method = "GET", body, cookie, headers = {} } = {}) => fetch(`${base}${path}`, {
  method,
  headers: {
    origin: "http://localhost:3000",
    ...(body ? { "content-type": "application/json" } : {}),
    ...(cookie ? { cookie } : {}),
    ...headers,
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

const makeListing = async (sellerId, price = 25, title = "Order test listing") => {
  const listing = await Listing.create({
    title,
    description: "A listing for order and checkout tests.",
    images: [],
    price,
    categoryId: (await Category.findOne())._id,
    condition: "used",
    location: "Dhaka",
    sellerId: (await import("../src/utils/objectId.js")).toObjectId(sellerId),
    status: "approved",
  });
  return String(listing._id);
};

const deliverWebhook = async (event) => {
  const payload = JSON.stringify(event);
  const signature = stripeSigning.webhooks.generateTestHeaderString({ payload, secret: webhookSecret });
  return fetch(`${base}/api/payments/webhook`, {
    method: "POST",
    headers: { "content-type": "application/json", "stripe-signature": signature, origin: "http://localhost:3000" },
    body: payload,
  });
};

before(async () => {
  mongod = await MongoMemoryServer.create({ instance: { dbName: "orders_test" } });
  process.env.MONGODB_URI = mongod.getUri("orders_test");
  db = await import("../src/config/db.js");
  const authConfig = await import("../src/config/betterAuth.js");
  const appModule = await import("../src/app.js");
  const ordersModule = await import("../src/services/order.service.js");
  User = (await import("../src/models/User.js")).User;
  Category = (await import("../src/models/Category.js")).Category;
  Listing = (await import("../src/models/Listing.js")).Listing;
  Order = (await import("../src/models/Order.js")).Order;
  Payment = (await import("../src/models/Payment.js")).Payment;
  await db.connectDB();
  auth = authConfig.createAuth(db.getDb());
  service = ordersModule.createOrderService({ stripe: stripeMock, webhookSecret, clientUrl: "http://localhost:3000", currency: "usd" });
  const app = appModule.createApp(auth, undefined, { orders: service });
  appServer = app.listen(0);
  await new Promise((resolve) => appServer.once("listening", resolve));
  server = appServer;
  base = `http://127.0.0.1:${server.address().port}`;

  const buyer = await signUp("orderbuyer");
  buyerId = buyer.id;
  buyerCookie = buyer.cookie;
  otherBuyerCookie = (await signUp("otherbuyer")).cookie;
  const seller = await signUp("orderseller", "sell");
  sellerCookie = seller.cookie;
  await User.collection.updateOne({ _id: seller.id }, { $set: { sellerStatus: "approved" } });
  await Category.create({ name: "Order tests", description: "Checkout tests" });
  listingId = await makeListing(seller.id, 25, "Test headphones");
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (db) await db.disconnectDB();
  if (mongod) await mongod.stop();
});

test("buyer checkout reserves an approved listing and uses its server price", async () => {
  const res = await request("/api/buyer/orders", {
    method: "POST",
    cookie: buyerCookie,
    body: {
      listingId,
      shippingAddress: "12 Market Road, Dhaka 1205",
      amount: 0.01,
      price: 0.01,
      paymentStatus: "paid",
      status: "delivered",
    },
  });
  assert.equal(res.status, 201, JSON.stringify(await json(res.clone())));
  const result = await json(res);
  assert.equal(result.order.amount, 25);
  assert.equal(result.order.status, "pending");
  assert.equal(result.order.paymentStatus, "unpaid");
  assert.match(result.checkoutUrl, /^https:\/\/checkout\.stripe\.test\/cs_test_orders_/);
  assert.equal(latestCheckout.payload.line_items[0].price_data.unit_amount, 2500);
  assert.ok(latestCheckout.payload.expires_at > Math.floor(Date.now() / 1000));
  assert.equal(latestCheckout.options.idempotencyKey, `bechedaw-order-${result.order.id}`);
  const reservedListing = await Listing.findById(listingId).lean();
  assert.equal(reservedListing.status, "approved");
  assert.equal(String(reservedListing.reservedOrderId), result.order.id);
  assert.ok(reservedListing.reservationExpiresAt instanceof Date);
  assert.equal((await Payment.findOne({ orderId: result.order.id })).status, "pending");

  const openBuyerOrders = await request(
    "/api/buyer/orders?status=pending&paymentStatus=unpaid", { cookie: buyerCookie }
  );
  const openCheckoutOrder = (await json(openBuyerOrders)).orders.find((item) => item.id === result.order.id);
  assert.equal(openCheckoutOrder.canCancelCheckout, true);
  const stripeSession = stripeSessions.get(result.order.checkoutSessionId);
  stripeSession.status = "complete";
  const processingBuyerOrders = await request(
    "/api/buyer/orders?status=pending&paymentStatus=unpaid", { cookie: buyerCookie }
  );
  const processingCheckoutOrder = (await json(processingBuyerOrders)).orders
    .find((item) => item.id === result.order.id);
  assert.equal(processingCheckoutOrder.canCancelCheckout, false);
  assert.equal(processingCheckoutOrder.dashboardPaymentStatus, "processing");
  stripeSession.status = "open";

  const createsBeforeResume = stripeCreateCalls;
  const resumedOpenCheckout = await request(`/api/buyer/orders/${result.order.id}/checkout`, {
    method: "POST", cookie: buyerCookie,
  });
  assert.equal(resumedOpenCheckout.status, 200);
  const resumedOpenData = await json(resumedOpenCheckout);
  assert.equal(resumedOpenData.order.id, result.order.id);
  assert.equal(resumedOpenData.checkoutUrl, result.checkoutUrl);
  assert.equal(stripeCreateCalls, createsBeforeResume);
  const anotherBuyerResume = await request(`/api/buyer/orders/${result.order.id}/checkout`, {
    method: "POST", cookie: otherBuyerCookie,
  });
  assert.equal(anotherBuyerResume.status, 404);

  const sellerListings = await request("/api/seller/listings", { cookie: sellerCookie });
  const sellerListing = (await json(sellerListings)).listings.find((item) => item.id === listingId);
  assert.equal(sellerListing.status, "approved");
  assert.equal(sellerListing.availabilityStatus, "reserved");
  const reservedEdit = await request(`/api/seller/listings/${listingId}`, {
    method: "PATCH", cookie: sellerCookie, body: { title: "Changed during checkout" },
  });
  assert.equal(reservedEdit.status, 404);
  const reservedDelete = await request(`/api/seller/listings/${listingId}`, {
    method: "DELETE", cookie: sellerCookie,
  });
  assert.equal(reservedDelete.status, 404);
  const browse = await request("/api/listings?limit=50");
  const browsedListing = (await json(browse)).listings.find((item) => item.id === listingId);
  assert.equal(browsedListing.status, "approved");
  assert.equal(browsedListing.availabilityStatus, "reserved");
  const publicDetails = await request(`/api/listings/${listingId}`);
  assert.equal((await json(publicDetails)).listing.availabilityStatus, "reserved");

  const duplicate = await request("/api/buyer/orders", {
    method: "POST", cookie: buyerCookie,
    body: { listingId, shippingAddress: "12 Market Road, Dhaka 1205" },
  });
  assert.equal(duplicate.status, 201);
  const resumed = await json(duplicate);
  assert.equal(resumed.order.id, result.order.id);
  assert.equal(resumed.checkoutUrl, result.checkoutUrl);
  assert.equal(await Order.countDocuments({ listingId }), 1);
  const duplicateFromAnotherBuyer = await request("/api/buyer/orders", {
    method: "POST", cookie: otherBuyerCookie,
    body: { listingId, shippingAddress: "45 Lake Road, Dhaka 1205" },
  });
  assert.equal(duplicateFromAnotherBuyer.status, 409);
});

test("buyer and seller order APIs enforce ownership and approved seller access", async () => {
  const buyerList = await request("/api/buyer/orders", { cookie: buyerCookie });
  assert.equal(buyerList.status, 200);
  const orders = (await json(buyerList)).orders;
  assert.equal(orders.length, 1);
  const otherBuyerList = await request("/api/buyer/orders", { cookie: otherBuyerCookie });
  assert.equal((await json(otherBuyerList)).orders.length, 0);
  const buyerPaidList = await request("/api/buyer/orders?paymentStatus=paid", { cookie: buyerCookie });
  assert.equal((await json(buyerPaidList)).orders.length, 0);
  const sellerPaidList = await request("/api/seller/orders?paymentStatus=paid", { cookie: sellerCookie });
  assert.equal((await json(sellerPaidList)).orders.length, 0);
  const id = orders[0].id;

  const deniedBuyer = await request(`/api/seller/orders/${id}`, { cookie: buyerCookie });
  assert.equal(deniedBuyer.status, 403);
  const deniedOtherBuyer = await request(`/api/buyer/orders/${id}`, { cookie: otherBuyerCookie });
  assert.equal(deniedOtherBuyer.status, 404);
  const sellerOrder = await request(`/api/seller/orders/${id}`, { cookie: sellerCookie });
  assert.equal(sellerOrder.status, 200);
  const pendingSellerOrder = (await json(sellerOrder)).order;
  assert.equal(pendingSellerOrder.status, "pending");
  assert.equal(pendingSellerOrder.paymentStatus, "unpaid");

  const badTransition = await request(`/api/seller/orders/${id}/status`, {
    method: "PATCH", cookie: sellerCookie, body: { status: "delivered" },
  });
  assert.equal(badTransition.status, 409);
});

test("buyer can cancel unpaid checkout, expire Stripe session, and release reservation idempotently", async () => {
  const seller = await User.collection.findOne({ role: "seller" });
  const cancelListingId = await makeListing(seller._id, 36, "Buyer cancellation item");
  const created = await request("/api/buyer/orders", {
    method: "POST", cookie: buyerCookie,
    body: { listingId: cancelListingId, shippingAddress: "4 Market Road, Dhaka 1205" },
  });
  assert.equal(created.status, 201);
  const order = (await json(created)).order;
  const sessionId = (await Order.findById(order.id)).checkoutSessionId;
  const expireCallsBefore = stripeExpireCalls;

  const denied = await request(`/api/buyer/orders/${order.id}/cancel`, {
    method: "POST", cookie: otherBuyerCookie,
  });
  assert.equal(denied.status, 404);
  assert.equal(stripeExpireCalls, expireCallsBefore);

  const response = await request(`/api/buyer/orders/${order.id}/cancel`, {
    method: "POST", cookie: buyerCookie,
  });
  assert.equal(response.status, 200, JSON.stringify(await json(response.clone())));
  const cancelled = (await json(response)).order;
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.paymentStatus, "failed");
  assert.equal(stripeSessions.get(sessionId).status, "expired");
  assert.equal(stripeExpireCalls, expireCallsBefore + 1);
  assert.equal((await Payment.findOne({ orderId: order.id })).status, "failed");
  assert.equal((await Payment.findOne({ orderId: order.id })).gatewayResponse.source, "buyer_cancelled");
  const explicitlyCancelledDashboardOrder = (await json(await request(
    "/api/buyer/orders", { cookie: buyerCookie }
  ))).orders.find((item) => item.id === order.id);
  assert.equal(explicitlyCancelledDashboardOrder.dashboardOrderStatus, "cancelled");
  assert.equal(explicitlyCancelledDashboardOrder.canContinuePayment, false);

  const availableListing = await Listing.findById(cancelListingId).lean();
  assert.equal(availableListing.status, "approved");
  assert.equal(availableListing.reservedOrderId, undefined);
  assert.equal(availableListing.reservationExpiresAt, undefined);
  const browsed = (await json(await request("/api/listings?limit=50"))).listings
    .find((item) => item.id === cancelListingId);
  assert.equal(browsed.availabilityStatus, "available");

  const repeatedCancel = await request(`/api/buyer/orders/${order.id}/cancel`, {
    method: "POST", cookie: buyerCookie,
  });
  assert.equal(repeatedCancel.status, 200);
  assert.equal(stripeExpireCalls, expireCallsBefore + 1);

  const expiryEvent = {
    id: "evt_expiry_after_buyer_cancel",
    object: "event",
    type: "checkout.session.expired",
    data: { object: { id: sessionId, metadata: { orderId: order.id } } },
  };
  assert.equal((await deliverWebhook(expiryEvent)).status, 200);
  assert.equal((await deliverWebhook(expiryEvent)).status, 200);
  assert.equal((await Order.findById(order.id)).paymentStatus, "failed");
  assert.equal((await Listing.findById(cancelListingId)).status, "approved");

  const originalBuyerPurchase = await request("/api/buyer/orders", {
    method: "POST", cookie: buyerCookie,
    body: { listingId: cancelListingId, shippingAddress: "4 Market Road, Dhaka 1205" },
  });
  assert.equal(originalBuyerPurchase.status, 201);
  const originalBuyerOrder = (await json(originalBuyerPurchase)).order;
  assert.notEqual(originalBuyerOrder.id, order.id);

  const cancelAgain = await request(`/api/buyer/orders/${originalBuyerOrder.id}/cancel`, {
    method: "POST", cookie: buyerCookie,
  });
  assert.equal(cancelAgain.status, 200);
  assert.equal(Boolean((await Listing.findById(cancelListingId)).reservedOrderId), false);

  const otherBuyerPurchase = await request("/api/buyer/orders", {
    method: "POST", cookie: otherBuyerCookie,
    body: { listingId: cancelListingId, shippingAddress: "45 Lake Road, Dhaka 1212" },
  });
  assert.equal(otherBuyerPurchase.status, 201);
  assert.equal((await Listing.findById(cancelListingId)).status, "approved");

  const otherBuyerRemove = await request(`/api/buyer/orders/${order.id}/history`, {
    method: "DELETE", cookie: otherBuyerCookie,
  });
  assert.equal(otherBuyerRemove.status, 404);
  const removed = await request(`/api/buyer/orders/${order.id}/history`, {
    method: "DELETE", cookie: buyerCookie,
  });
  assert.equal(removed.status, 200);
  assert.equal((await json(removed)).removed, true);
  assert.equal(await Order.countDocuments({ _id: order.id }), 0);
  assert.equal(await Payment.countDocuments({ orderId: order.id }), 0);
  assert.ok(await Listing.findById(cancelListingId));
  assert.equal(
    String((await Listing.findById(cancelListingId)).reservedOrderId),
    (await json(otherBuyerPurchase)).order.id
  );
  const visibleBuyerOrders = (await json(await request("/api/buyer/orders", { cookie: buyerCookie }))).orders;
  assert.equal(visibleBuyerOrders.some((item) => item.id === order.id), false);
  const removedOrderDetails = await request(`/api/buyer/orders/${order.id}`, { cookie: buyerCookie });
  assert.equal(removedOrderDetails.status, 404);
  const removedAgain = await request(`/api/buyer/orders/${order.id}/history`, {
    method: "DELETE", cookie: buyerCookie,
  });
  assert.equal(removedAgain.status, 404);
});

test("checkout stays reserved when Stripe cannot confirm cancellation", async () => {
  const seller = await User.collection.findOne({ role: "seller" });
  const protectedListingId = await makeListing(seller._id, 37, "Protected reservation item");
  const created = await request("/api/buyer/orders", {
    method: "POST", cookie: buyerCookie,
    body: { listingId: protectedListingId, shippingAddress: "9 Market Road, Dhaka 1205" },
  });
  assert.equal(created.status, 201);
  const order = (await json(created)).order;
  const sessionId = (await Order.findById(order.id)).checkoutSessionId;
  failNextStripeExpire = true;

  const failedCancel = await request(`/api/buyer/orders/${order.id}/cancel`, {
    method: "POST", cookie: buyerCookie,
  });
  assert.equal(failedCancel.status, 503);
  assert.equal((await Order.findById(order.id)).status, "pending");
  assert.equal((await Order.findById(order.id)).paymentStatus, "unpaid");
  assert.equal(String((await Listing.findById(protectedListingId)).reservedOrderId), order.id);
  assert.equal(stripeSessions.get(sessionId).status, "open");
});

test("Stripe signatures are verified and paid webhook processing is idempotent", async () => {
  const order = await Order.findOne({ listingId }).lean();
  const invalid = await fetch(`${base}/api/payments/webhook`, {
    method: "POST", headers: { "content-type": "application/json", "stripe-signature": "invalid" }, body: "{}",
  });
  assert.equal(invalid.status, 400);

  const event = {
    id: "evt_paid_once",
    object: "event",
    type: "checkout.session.completed",
    data: { object: {
      id: order.checkoutSessionId,
      metadata: { orderId: String(order._id) },
      payment_status: "paid",
      amount_total: 2500,
      currency: "usd",
    } },
  };
  const wrongAmount = structuredClone(event);
  wrongAmount.id = "evt_wrong_amount";
  wrongAmount.data.object.amount_total = 100;
  const rejectedAmount = await deliverWebhook(wrongAmount);
  assert.equal(rejectedAmount.status, 400);
  assert.equal((await Order.findById(order._id)).paymentStatus, "unpaid");

  const first = await deliverWebhook(event);
  assert.equal(first.status, 200, JSON.stringify(await json(first.clone())));
  const second = await deliverWebhook(event);
  assert.equal(second.status, 200);
  const paidOrder = await Order.findById(order._id).lean();
  assert.equal(paidOrder.paymentStatus, "paid");
  assert.equal(paidOrder.status, "confirmed");
  const expireCallsBeforePaidCancellation = stripeExpireCalls;
  const paidCancellation = await request(`/api/buyer/orders/${order._id}/cancel`, {
    method: "POST", cookie: buyerCookie,
  });
  assert.equal(paidCancellation.status, 409);
  assert.equal(stripeExpireCalls, expireCallsBeforePaidCancellation);
  const soldListing = await Listing.findById(listingId).lean();
  assert.equal(soldListing.status, "sold");
  assert.equal(String(soldListing.soldOrderId), String(order._id));
  assert.equal(soldListing.reservedOrderId, undefined);
  assert.equal(soldListing.reservationExpiresAt, undefined);

  const soldBrowse = (await json(await request("/api/listings?limit=50"))).listings
    .find((item) => item.id === String(listingId));
  assert.equal(soldBrowse.status, "sold");
  assert.equal(soldBrowse.availabilityStatus, "sold");

  const duplicatePurchase = await request("/api/buyer/orders", {
    method: "POST", cookie: otherBuyerCookie,
    body: { listingId, shippingAddress: "55 Lake Road, Dhaka 1212" },
  });
  assert.equal(duplicatePurchase.status, 409);
  assert.equal(await Order.countDocuments({ listingId }), 1);

  assert.equal(await Payment.countDocuments({ orderId: order._id }), 1);
  assert.equal((await Payment.findOne({ orderId: order._id })).status, "paid");
  const paidHistoryRemoval = await request(`/api/buyer/orders/${order._id}/history`, {
    method: "DELETE", cookie: buyerCookie,
  });
  assert.equal(paidHistoryRemoval.status, 409);
  const paidBuyerOrders = (await json(await request(
    "/api/buyer/orders?paymentStatus=paid", { cookie: buyerCookie }
  ))).orders;
  assert.ok(paidBuyerOrders.some((item) => item.id === String(order._id)));
  const paidSellerOrders = (await json(await request(
    "/api/seller/orders?paymentStatus=paid", { cookie: sellerCookie }
  ))).orders;
  assert.ok(paidSellerOrders.some((item) => item.id === String(order._id)));

  const shipped = await request(`/api/seller/orders/${order._id}/status`, {
    method: "PATCH", cookie: sellerCookie, body: { status: "shipped" },
  });
  assert.equal(shipped.status, 200);
  const delivered = await request(`/api/seller/orders/${order._id}/status`, {
    method: "PATCH", cookie: sellerCookie, body: { status: "delivered" },
  });
  assert.equal(delivered.status, 200);

  const soldEdit = await request(`/api/seller/listings/${listingId}`, {
    method: "PATCH", cookie: sellerCookie, body: { title: "Seller edited sold listing" },
  });
  assert.equal(soldEdit.status, 200);
  assert.equal((await json(soldEdit)).listing.status, "sold");
  const soldDelete = await request(`/api/seller/listings/${listingId}`, {
    method: "DELETE", cookie: sellerCookie,
  });
  assert.equal(soldDelete.status, 200);
});

test("verified Stripe reconciliation updates only matching order, payment, and reservation idempotently", async () => {
  const seller = await User.collection.findOne({ role: "seller" });
  const matchingListingId = await makeListing(seller._id, 44, "Reconciliation matching item");
  const created = await request("/api/buyer/orders", {
    method: "POST", cookie: buyerCookie,
    body: { listingId: matchingListingId, shippingAddress: "21 Hill Road, Dhaka 1212" },
  });
  assert.equal(created.status, 201);
  const order = (await json(created)).order;
  const session = stripeSessions.get(order.checkoutSessionId);
  session.status = "complete";
  session.payment_status = "paid";

  const verified = await service.verifyPaidCheckout(order.id, buyerId);
  assert.equal(String(verified.order._id), order.id);
  assert.equal((await Order.findById(order.id)).paymentStatus, "unpaid");
  assert.equal((await Payment.findOne({ orderId: order.id })).status, "pending");
  assert.equal(String((await Listing.findById(matchingListingId)).reservedOrderId), order.id);

  const dashboardOrder = (await json(await request("/api/buyer/orders", { cookie: buyerCookie })))
    .orders.find((item) => item.id === order.id);
  assert.equal(dashboardOrder.dashboardPaymentStatus, "paid");
  assert.equal(dashboardOrder.dashboardOrderStatus, "confirmed");
  assert.equal((await Order.findById(order.id)).paymentStatus, "paid");
  assert.equal((await Payment.findOne({ orderId: order.id })).status, "paid");

  const reconciled = await service.reconcilePaidCheckout(order.id, buyerId);
  assert.equal(reconciled.paymentStatus, "paid");
  assert.equal(reconciled.status, "confirmed");
  assert.equal((await Payment.find({ orderId: order.id })).length, 1);
  assert.equal((await Payment.findOne({ orderId: order.id })).status, "paid");
  const soldListing = await Listing.findById(matchingListingId).lean();
  assert.equal(soldListing.status, "sold");
  assert.equal(String(soldListing.soldOrderId), order.id);
  assert.equal(soldListing.reservedOrderId, undefined);

  await service.reconcilePaidCheckout(order.id, buyerId);
  assert.equal(await Order.countDocuments({ _id: order.id }), 1);
  assert.equal(await Payment.countDocuments({ orderId: order.id }), 1);

  const mismatchedListingId = await makeListing(seller._id, 45, "Reconciliation reservation mismatch item");
  const mismatchedCreated = await request("/api/buyer/orders", {
    method: "POST", cookie: buyerCookie,
    body: { listingId: mismatchedListingId, shippingAddress: "22 Hill Road, Dhaka 1212" },
  });
  assert.equal(mismatchedCreated.status, 201);
  const mismatchedOrder = (await json(mismatchedCreated)).order;
  const mismatchedSession = stripeSessions.get(mismatchedOrder.checkoutSessionId);
  mismatchedSession.status = "complete";
  mismatchedSession.payment_status = "paid";
  const otherReservationId = new (await import("mongoose")).default.Types.ObjectId();
  await Listing.updateOne({ _id: mismatchedListingId }, { $set: { reservedOrderId: otherReservationId } });

  const paidWithoutReservation = await service.reconcilePaidCheckout(mismatchedOrder.id, buyerId);
  assert.equal(paidWithoutReservation.paymentStatus, "paid");
  assert.equal((await Payment.findOne({ orderId: mismatchedOrder.id })).status, "paid");
  const stillReserved = await Listing.findById(mismatchedListingId).lean();
  assert.equal(stillReserved.status, "approved");
  assert.equal(String(stillReserved.reservedOrderId), String(otherReservationId));
  assert.equal(stillReserved.soldOrderId, null);
});

test("expired Stripe checkout stays awaiting payment, releases the reservation, and resumes the same order", async () => {
  const seller = await User.collection.findOne({ role: "seller" });
  const expiredListingId = await makeListing(seller._id, 40, "Expired checkout item");
  const created = await request("/api/buyer/orders", {
    method: "POST", cookie: buyerCookie,
    body: { listingId: expiredListingId, shippingAddress: "8 River Street, Dhaka 1212" },
  });
  assert.equal(created.status, 201);
  const order = (await json(created)).order;
  const reservedListing = await Listing.findById(expiredListingId).lean();
  assert.equal(reservedListing.status, "approved");
  assert.equal(String(reservedListing.reservedOrderId), order.id);
  const sessionId = (await Order.findById(order.id)).checkoutSessionId;
  stripeSessions.get(sessionId).status = "expired";
  await Listing.updateOne(
    { _id: expiredListingId, reservedOrderId: order.id },
    { $set: { reservationExpiresAt: new Date(Date.now() - 1000) } }
  );
  const beforeWebhook = (await json(await request("/api/buyer/orders", { cookie: buyerCookie })))
    .orders.find((item) => item.id === order.id);
  assert.equal(beforeWebhook.paymentStatus, "unpaid");
  assert.equal(beforeWebhook.status, "pending");
  assert.equal(beforeWebhook.dashboardPaymentStatus, "pending");
  assert.equal(beforeWebhook.canContinuePayment, true);
  assert.equal(String((await Listing.findById(expiredListingId)).reservedOrderId), order.id);
  const beforeWebhookBrowse = (await json(await request("/api/listings?limit=50"))).listings
    .find((item) => item.id === expiredListingId);
  assert.equal(beforeWebhookBrowse.availabilityStatus, "available");
  const event = {
    id: "evt_checkout_expired",
    object: "event",
    type: "checkout.session.expired",
    data: { object: { id: sessionId, metadata: { orderId: order.id } } },
  };
  const response = await deliverWebhook(event);
  assert.equal(response.status, 200);
  const updatedOrder = await Order.findById(order.id).lean();
  assert.equal(updatedOrder.status, "pending");
  assert.equal(updatedOrder.paymentStatus, "unpaid");
  const afterWebhook = (await json(await request("/api/buyer/orders", { cookie: buyerCookie })))
    .orders.find((item) => item.id === order.id);
  assert.equal(afterWebhook.status, "pending");
  assert.equal(afterWebhook.paymentStatus, "unpaid");
  assert.equal(afterWebhook.dashboardPaymentStatus, "pending");
  assert.equal(afterWebhook.canContinuePayment, true);
  const availableListing = await Listing.findById(expiredListingId).lean();
  assert.equal(availableListing.status, "approved");
  assert.equal(availableListing.reservedOrderId, undefined);
  assert.equal((await Payment.findOne({ orderId: order.id })).status, "pending");
  const browsedAvailable = (await json(await request("/api/listings?limit=50"))).listings
    .find((item) => item.id === expiredListingId);
  assert.equal(browsedAvailable.availabilityStatus, "available");
  const repeated = await deliverWebhook(event);
  assert.equal(repeated.status, 200);
  assert.equal((await Listing.findById(expiredListingId)).status, "approved");

  const [retried, retriedAgain] = await Promise.all([
    request(`/api/buyer/orders/${order.id}/checkout`, { method: "POST", cookie: buyerCookie }),
    request(`/api/buyer/orders/${order.id}/checkout`, { method: "POST", cookie: buyerCookie }),
  ]);
  assert.equal(retried.status, 200, JSON.stringify(await json(retried.clone())));
  assert.equal(retriedAgain.status, 200, JSON.stringify(await json(retriedAgain.clone())));
  const retriedData = await json(retried);
  const retriedAgainData = await json(retriedAgain);
  assert.equal(retriedData.order.id, order.id);
  assert.equal(retriedAgainData.order.id, order.id);
  assert.equal(retriedData.checkoutUrl, retriedAgainData.checkoutUrl);
  assert.notEqual(retriedData.checkoutUrl, created.checkoutUrl);
  assert.equal(await Order.countDocuments({ _id: order.id }), 1);
  assert.equal(await Payment.countDocuments({ orderId: order.id }), 1);
  assert.equal((await Payment.findOne({ orderId: order.id })).status, "pending");
  assert.equal((await Order.findById(order.id)).checkoutSessionId, (await Payment.findOne({ orderId: order.id })).transactionId);
  assert.equal(String((await Listing.findById(expiredListingId)).reservedOrderId), order.id);

  const competingBuyer = await request("/api/buyer/orders", {
    method: "POST", cookie: otherBuyerCookie,
    body: { listingId: expiredListingId, shippingAddress: "88 River Road, Dhaka 1212" },
  });
  assert.equal(competingBuyer.status, 409);

  const replacementOrder = await Order.findById(order.id).lean();
  const replacementSession = stripeSessions.get(replacementOrder.checkoutSessionId);
  replacementSession.status = "complete";
  replacementSession.payment_status = "paid";
  const paidRetry = await deliverWebhook({
    id: "evt_retry_checkout_paid",
    object: "event",
    type: "checkout.session.completed",
    data: { object: {
      id: replacementOrder.checkoutSessionId,
      metadata: { orderId: order.id },
      client_reference_id: order.id,
      payment_status: "paid",
      amount_total: 4000,
      currency: "usd",
    } },
  });
  assert.equal(paidRetry.status, 200);
  assert.equal((await Order.findById(order.id)).paymentStatus, "paid");
  assert.equal((await Order.findById(order.id)).status, "confirmed");
  assert.equal((await Payment.findOne({ orderId: order.id })).status, "paid");
  const soldAfterRetry = await Listing.findById(expiredListingId).lean();
  assert.equal(soldAfterRetry.status, "sold");
  assert.equal(String(soldAfterRetry.soldOrderId), order.id);
  assert.equal(soldAfterRetry.reservedOrderId, undefined);
  const browseSoldAfterRetry = (await json(await request("/api/listings?limit=50"))).listings
    .find((item) => item.id === expiredListingId);
  assert.equal(browseSoldAfterRetry.availabilityStatus, "sold");
});

test("buying again after expiry resumes the existing buyer order", async () => {
  const seller = await User.collection.findOne({ role: "seller" });
  const expiredListingId = await makeListing(seller._id, 28, "Expired session replacement item");
  const created = await request("/api/buyer/orders", {
    method: "POST", cookie: buyerCookie,
    body: { listingId: expiredListingId, shippingAddress: "17 River Road, Dhaka 1212" },
  });
  assert.equal(created.status, 201);
  const originalOrder = (await json(created)).order;
  const originalSessionId = (await Order.findById(originalOrder.id)).checkoutSessionId;
  await stripeMock.checkout.sessions.expire(originalSessionId);

  const restarted = await request("/api/buyer/orders", {
    method: "POST", cookie: buyerCookie,
    body: { listingId: expiredListingId, shippingAddress: "18 River Road, Dhaka 1212" },
  });
  assert.equal(restarted.status, 201, JSON.stringify(await json(restarted.clone())));
  const replacement = await json(restarted);
  assert.equal(replacement.order.id, originalOrder.id);
  assert.notEqual(replacement.checkoutUrl, created.checkoutUrl);

  const resumedOrder = await Order.findById(originalOrder.id).lean();
  assert.equal(resumedOrder.status, "pending");
  assert.equal(resumedOrder.paymentStatus, "unpaid");
  assert.equal((await Payment.findOne({ orderId: originalOrder.id })).status, "pending");
  assert.equal(await Order.countDocuments({ listingId: expiredListingId }), 1);
  assert.equal(await Payment.countDocuments({ orderId: originalOrder.id }), 1);
  const listing = await Listing.findById(expiredListingId).lean();
  assert.equal(listing.status, "approved");
  assert.equal(String(listing.reservedOrderId), originalOrder.id);
});

test("a missing old Stripe session can be retried without creating another order", async () => {
  const seller = await User.collection.findOne({ role: "seller" });
  const staleListingId = await makeListing(seller._id, 31, "Missing checkout session item");
  const created = await request("/api/buyer/orders", {
    method: "POST", cookie: buyerCookie,
    body: { listingId: staleListingId, shippingAddress: "27 River Road, Dhaka 1212" },
  });
  assert.equal(created.status, 201);
  const originalOrder = (await json(created)).order;
  const originalSessionId = (await Order.findById(originalOrder.id)).checkoutSessionId;
  stripeSessions.delete(originalSessionId);

  const restarted = await request("/api/buyer/orders", {
    method: "POST", cookie: buyerCookie,
    body: { listingId: staleListingId, shippingAddress: "28 River Road, Dhaka 1212" },
  });
  assert.equal(restarted.status, 201, JSON.stringify(await json(restarted.clone())));
  const replacement = await json(restarted);
  assert.equal(replacement.order.id, originalOrder.id);
  assert.notEqual(replacement.checkoutUrl, created.checkoutUrl);
  assert.equal((await Order.findById(originalOrder.id)).paymentStatus, "unpaid");
  assert.equal((await Payment.findOne({ orderId: originalOrder.id })).status, "pending");
  assert.equal(await Order.countDocuments({ listingId: staleListingId }), 1);
  assert.equal(await Payment.countDocuments({ orderId: originalOrder.id }), 1);
});

test("failed asynchronous checkout releases only its reservation and remains retryable", async () => {
  const seller = await User.collection.findOne({ role: "seller" });
  const failedListingId = await makeListing(seller._id, 32, "Failed checkout item");
  const created = await request("/api/buyer/orders", {
    method: "POST", cookie: buyerCookie,
    body: { listingId: failedListingId, shippingAddress: "19 Hill Road, Dhaka 1212" },
  });
  assert.equal(created.status, 201);
  const order = (await json(created)).order;
  const sessionId = (await Order.findById(order.id)).checkoutSessionId;
  const event = {
    id: "evt_checkout_async_failed",
    object: "event",
    type: "checkout.session.async_payment_failed",
    data: { object: { id: sessionId, metadata: { orderId: order.id }, payment_status: "unpaid" } },
  };

  const first = await deliverWebhook(event);
  const second = await deliverWebhook(event);
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  const stripeSession = stripeSessions.get(sessionId);
  stripeSession.status = "complete";
  stripeSession.payment_status = "unpaid";
  const pendingAfterFailedAttempt = (await json(await request("/api/buyer/orders", { cookie: buyerCookie })))
    .orders.find((item) => item.id === order.id);
  assert.equal(pendingAfterFailedAttempt.dashboardPaymentStatus, "pending");
  assert.equal(pendingAfterFailedAttempt.canContinuePayment, true);
  const failedOrder = await Order.findById(order.id).lean();
  assert.equal(failedOrder.status, "pending");
  assert.equal(failedOrder.paymentStatus, "unpaid");
  const releasedListing = await Listing.findById(failedListingId).lean();
  assert.equal(releasedListing.status, "approved");
  assert.equal(releasedListing.reservedOrderId, undefined);
  assert.equal((await Payment.findOne({ orderId: order.id })).status, "pending");

  const retried = await request(`/api/buyer/orders/${order.id}/checkout`, {
    method: "POST", cookie: buyerCookie,
  });
  assert.equal(retried.status, 200);
  assert.equal((await json(retried)).order.id, order.id);
  assert.equal(await Order.countDocuments({ listingId: failedListingId }), 1);
  assert.equal(await Payment.countDocuments({ orderId: order.id }), 1);
});

test("legacy expiry failures display as awaiting payment and recover on the same order", async () => {
  const seller = await User.collection.findOne({ role: "seller" });
  const listingId = await makeListing(seller._id, 34, "Legacy abandoned checkout item");
  const created = await request("/api/buyer/orders", {
    method: "POST", cookie: buyerCookie,
    body: { listingId, shippingAddress: "41 River Road, Dhaka 1205" },
  });
  assert.equal(created.status, 201);
  const order = (await json(created)).order;
  const sessionId = (await Order.findById(order.id)).checkoutSessionId;
  stripeSessions.get(sessionId).status = "expired";
  await Order.updateOne(
    { _id: order.id },
    { $set: { status: "cancelled", paymentStatus: "failed" } }
  );
  await Payment.updateOne(
    { orderId: order.id },
    { $set: { status: "failed", gatewayResponse: { checkoutSessionId: sessionId, eventId: "evt_legacy_expiry" } } }
  );
  await Listing.updateOne(
    { _id: listingId, reservedOrderId: order.id },
    { $unset: { reservedOrderId: 1, reservationExpiresAt: 1 } }
  );

  const displayed = (await json(await request("/api/buyer/orders", { cookie: buyerCookie })))
    .orders.find((item) => item.id === order.id);
  assert.equal(displayed.status, "cancelled");
  assert.equal(displayed.dashboardOrderStatus, "pending");
  assert.equal(displayed.dashboardPaymentStatus, "pending");
  assert.equal(displayed.canContinuePayment, true);

  const retried = await request(`/api/buyer/orders/${order.id}/checkout`, {
    method: "POST", cookie: buyerCookie,
  });
  assert.equal(retried.status, 200, JSON.stringify(await json(retried.clone())));
  const retryResult = await json(retried);
  assert.equal(retryResult.order.id, order.id);
  assert.notEqual(retryResult.checkoutUrl, created.checkoutUrl);
  assert.equal((await Order.findById(order.id)).status, "pending");
  assert.equal((await Order.findById(order.id)).paymentStatus, "unpaid");
  assert.equal((await Payment.findOne({ orderId: order.id })).status, "pending");
  assert.equal(await Order.countDocuments({ listingId }), 1);
  assert.equal(await Payment.countDocuments({ orderId: order.id }), 1);
});
