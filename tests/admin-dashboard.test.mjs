import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { MongoMemoryServer } from "mongodb-memory-server";

process.env.MONGODB_URI ||= "mongodb://127.0.0.1:27017/admin_dashboard_test";
process.env.BETTER_AUTH_SECRET ||= "test-only-secret-at-least-32-characters-long";
process.env.BETTER_AUTH_URL ||= "http://localhost:5000";
process.env.CLIENT_URL ||= "http://localhost:3000";

let mongod, server, db, base, auth, ordersService;
let AdminAuditLog, Category, Listing, Order, Payment, Review, SellerApplication, User;
let adminCookie, buyerCookie, buyerId, sellerCookie, sellerId, pendingSellerCookie, pendingSellerId;
let categoryId, pendingApplicationId, rejectedApplicationId, pendingListingId, approvedListingId;
let paidOrderId, unpaidOrderId, paidPaymentId, unpaidPaymentId, reviewId;
let refundCreated = 0;

const stripeMock = {
  checkout: {
    sessions: {
      create: async ({ metadata }) => ({
        id: `cs_dash_${metadata.orderId}`,
        url: `https://checkout.stripe.test/cs_dash_${metadata.orderId}`,
        status: "open",
        payment_status: "unpaid",
        metadata,
        client_reference_id: metadata.orderId,
      }),
      retrieve: async (id) => ({
        id,
        url: `https://checkout.stripe.test/${id}`,
        status: id.includes("unpaid") ? "open" : "complete",
        payment_status: id.includes("unpaid") ? "unpaid" : "paid",
        amount_total: 2500,
        currency: "usd",
        payment_intent: "pi_dash_paid",
        metadata: { orderId: id.replace("cs_dash_", "") },
        client_reference_id: id.replace("cs_dash_", ""),
      }),
      expire: async (id) => ({ id, status: "expired", payment_status: "unpaid" }),
    },
  },
  refunds: {
    create: async () => {
      refundCreated += 1;
      return { id: `re_dash_${refundCreated}`, status: "succeeded" };
    },
  },
};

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

const signUp = async (prefix, accountType) => {
  const res = await request("/api/auth/sign-up/email", {
    method: "POST",
    body: {
      name: prefix,
      email: `${prefix}-${Date.now()}-${Math.random()}@example.com`.replace(/[^a-zA-Z0-9@._-]/g, ""),
      password: "PassWord1",
      ...(accountType ? { accountType } : {}),
      ...(accountType === "sell"
        ? {
            businessName: `${prefix} Shop`,
            businessDescription: `Seller registration for ${prefix}.`,
            nidOrDocument: `NID-${prefix}`,
          }
        : {}),
    },
  });
  assert.equal(res.status, 200, JSON.stringify(await json(res.clone())));
  const body = await json(res.clone());
  return { cookie: cookies(res), id: body.user.id };
};

before(async () => {
  mongod = await MongoMemoryServer.create({ instance: { dbName: "admin_dashboard_test" } });
  process.env.MONGODB_URI = mongod.getUri("admin_dashboard_test");

  db = await import("../src/config/db.js");
  const authConfig = await import("../src/config/betterAuth.js");
  const appModule = await import("../src/app.js");
  const ordersModule = await import("../src/services/order.service.js");
  const { seedAdmin } = await import("../src/services/seedAdmin.service.js");

  ({ AdminAuditLog, Category, Listing, Order, Payment, Review, SellerApplication, User } =
    await import("../src/models/index.js"));

  await db.connectDB();
  auth = authConfig.createAuth(db.getDb());
  ordersService = ordersModule.createOrderService({
    stripe: stripeMock,
    webhookSecret: "whsec_dash_test",
    clientUrl: "http://localhost:3000",
    currency: "usd",
  });
  const app = appModule.createApp(auth, undefined, { orders: ordersService });
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;

  await seedAdmin(auth, {
    name: "Dashboard Admin",
    email: "dashboard-admin@example.com",
    password: "AdminPass1",
  });
  const adminSignIn = await request("/api/auth/sign-in/email", {
    method: "POST",
    body: { email: "dashboard-admin@example.com", password: "AdminPass1" },
  });
  assert.equal(adminSignIn.status, 200);
  adminCookie = cookies(adminSignIn);

  const buyer = await signUp("dashbuyer");
  buyerCookie = buyer.cookie;
  buyerId = buyer.id;

  const seller = await signUp("dashseller", "sell");
  sellerCookie = seller.cookie;
  sellerId = seller.id;
  await User.collection.updateOne({ _id: sellerId }, { $set: { sellerStatus: "approved" } });

  const pending = await signUp("dashpending", "sell");
  pendingSellerCookie = pending.cookie;
  pendingSellerId = pending.id;
  const pendingApp = await SellerApplication.findOne({ userId: pendingSellerId, status: "pending" });
  pendingApplicationId = String(pendingApp._id);
  await SellerApplication.updateOne(
    { _id: pendingApp._id },
    { $set: { status: "rejected", reviewedAt: new Date() } }
  );
  rejectedApplicationId = pendingApplicationId;
  await User.collection.updateOne({ _id: pendingSellerId }, { $set: { sellerStatus: "rejected" } });

  const category = await Category.create({ name: "Dash Electronics", description: "Gadgets" });
  categoryId = String(category._id);

  const createListing = async (title, status) => {
    const res = await request("/api/seller/listings", {
      method: "POST",
      cookie: sellerCookie,
      body: {
        title,
        description: "Dashboard listing",
        price: 25,
        categoryId,
        condition: "new",
        location: "Dhaka",
        images: [],
      },
    });
    assert.equal(res.status, 201, JSON.stringify(await json(res.clone())));
    const id = (await json(res.clone())).listing.id;
    if (status !== "pending") await Listing.updateOne({ _id: id }, { $set: { status } });
    return id;
  };
  pendingListingId = await createListing("Pending dash item", "pending");
  approvedListingId = await createListing("Approved dash item", "approved");
  await Listing.updateOne({ _id: approvedListingId }, { $set: { isFeatured: true } });

  const paidOrder = await Order.create({
    buyerId: buyerId,
    sellerId,
    listingId: approvedListingId,
    amount: 25,
    status: "confirmed",
    paymentStatus: "paid",
    shippingAddress: "123 Dashboard Road",
    listingTitle: "Approved dash item",
  });
  paidOrderId = String(paidOrder._id);
  await Order.updateOne({ _id: paidOrder._id }, { $set: { checkoutSessionId: `cs_dash_${paidOrderId}` } });
  const paidPayment = await Payment.create({
    orderId: paidOrder._id,
    transactionId: `cs_dash_${paidOrderId}`,
    amount: 25,
    method: "stripe",
    status: "paid",
  });
  paidPaymentId = String(paidPayment._id);

  const unpaidOrder = await Order.create({
    buyerId: buyerId,
    sellerId,
    listingId: approvedListingId,
    amount: 25,
    status: "pending",
    paymentStatus: "unpaid",
    shippingAddress: "123 Dashboard Road",
    listingTitle: "Approved dash item",
  });
  unpaidOrderId = String(unpaidOrder._id);
  await Order.updateOne({ _id: unpaidOrder._id }, { $set: { checkoutSessionId: `cs_dash_${unpaidOrderId}_unpaid` } });
  const unpaidPayment = await Payment.create({
    orderId: unpaidOrder._id,
    transactionId: `cs_dash_${unpaidOrderId}_unpaid`,
    amount: 25,
    method: "stripe",
    status: "pending",
  });
  unpaidPaymentId = String(unpaidPayment._id);

  const review = await Review.create({
    orderId: paidOrder._id,
    reviewerId: buyerId,
    sellerId,
    listingId: approvedListingId,
    rating: 4,
    comment: "Quality dash item",
  });
  reviewId = String(review._id);
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (db) await db.disconnectDB();
  if (mongod) await mongod.stop();
});

test("new admin endpoints enforce admin-only authorization", async () => {
  const endpoints = [
    ["/api/admin/notifications", "GET"],
    ["/api/admin/orders", "GET"],
    [`/api/admin/orders/${paidOrderId}`, "GET"],
    [`/api/admin/orders/${paidOrderId}/status`, "PATCH"],
    [`/api/admin/orders/${paidOrderId}/refund`, "POST"],
    ["/api/admin/transactions", "GET"],
    ["/api/admin/transactions/export", "GET"],
    ["/api/admin/reviews", "GET"],
    [`/api/admin/reviews/${reviewId}`, "DELETE"],
    [`/api/admin/listings/${approvedListingId}/status`, "PATCH"],
    [`/api/admin/listings/${approvedListingId}/featured`, "PATCH"],
    [`/api/admin/users/${buyerId}/promote`, "POST"],
    [`/api/admin/users/${buyerId}/orders`, "GET"],
    [`/api/admin/sellers/${sellerId}`, "GET"],
    [`/api/admin/applications/${rejectedApplicationId}/reconsider`, "POST"],
    ["/api/admin/images", "POST"],
  ];
  for (const [path, method] of endpoints) {
    const body = method === "PATCH" && path.includes("/status") ? { status: "shipped" }
      : method === "PATCH" && path.includes("/featured") ? { isFeatured: true }
      : method === "POST" ? {} : undefined;
    const anonymous = await request(path, { method, body });
    const buyer = await request(path, { method, body, cookie: buyerCookie });
    const seller = await request(path, { method, body, cookie: sellerCookie });
    assert.equal(anonymous.status, 401, `${method} ${path} anonymous`);
    assert.equal(buyer.status, 403, `${method} ${path} buyer`);
    assert.equal(seller.status, 403, `${method} ${path} seller`);
  }
});

test("analytics expose real trends, distributions and previous-period comparisons", async () => {
  const res = await request("/api/admin/analytics", {
    cookie: adminCookie,
    query: { months: 3 },
  });
  assert.equal(res.status, 200);
  const analytics = await json(res);
  assert.equal(analytics.totals.users, await User.collection.countDocuments({}));
  assert.equal(analytics.totals.activeListings, 1);
  assert.equal(analytics.totals.pendingListings, 1);
  assert.equal(analytics.totals.successfulRevenue, 25);
  assert.equal(analytics.range.months, 3);
  assert.ok(Array.isArray(analytics.monthlyListings));
  assert.ok(Array.isArray(analytics.monthlyOrders));
  assert.ok(Array.isArray(analytics.orderStatusDistribution));
  assert.ok(Array.isArray(analytics.listingStatusDistribution));
  assert.ok(analytics.periodComparison);
  const listingTotals = analytics.monthlyListings.reduce((sum, row) => sum + row.total, 0);
  assert.equal(listingTotals, 2);
});

test("notifications use real pending counts", async () => {
  const res = await request("/api/admin/notifications", { cookie: adminCookie });
  assert.equal(res.status, 200);
  const data = await json(res);
  assert.equal(data.counts.pendingApplications, 1);
  assert.equal(data.counts.pendingListings, 1);
  assert.equal(data.counts.pendingOrders, 1);
  assert.ok(data.items.some((item) => item.href === "/dashboard/admin/sellers"));
});

test("user promotion is atomic, secure and creates an approved seller record", async () => {
  const promoted = await request(`/api/admin/users/${buyerId}/promote`, {
    method: "POST",
    cookie: adminCookie,
  });
  assert.equal(promoted.status, 200, JSON.stringify(await json(promoted.clone())));
  const promotedBody = await json(promoted);
  assert.equal(promotedBody.user.role, "seller");
  assert.equal(promotedBody.user.sellerStatus, "approved");

  const application = await SellerApplication.findOne({ userId: buyerId, status: "approved" }).lean();
  assert.ok(application);
  assert.equal(application.legacyRegistration, true);

  const duplicate = await request(`/api/admin/users/${buyerId}/promote`, {
    method: "POST",
    cookie: adminCookie,
  });
  assert.equal(duplicate.status, 409);

  const adminStatus = await json(await request("/api/admin/status", { cookie: adminCookie }));
  const selfPromote = await request(`/api/admin/users/${adminStatus.admin.id}/promote`, {
    method: "POST",
    cookie: adminCookie,
  });
  assert.equal(selfPromote.status, 409);
});

test("user details include order history and seller board includes real stats", async () => {
  const history = await request(`/api/admin/users/${buyerId}/orders`, {
    cookie: adminCookie,
    query: { limit: 10 },
  });
  assert.equal(history.status, 200);
  const historyBody = await json(history);
  assert.equal(historyBody.pagination.total, 2);

  const sellers = await json(await request("/api/admin/sellers", {
    cookie: adminCookie,
    query: { status: "approved", q: "dashseller" },
  }));
  assert.equal(sellers.sellers.length, 1);
  assert.equal(sellers.sellers[0].totalListings, 2);
  assert.equal(sellers.sellers[0].totalSales, 1);
  assert.equal(sellers.sellers[0].revenue, 25);

  const details = await json(await request(`/api/admin/sellers/${sellerId}`, { cookie: adminCookie }));
  assert.equal(details.seller.id, sellerId);
  assert.equal(details.listings.length, 2);
  assert.equal(details.orders.length, 1);
});

test("application reconsideration and seller rejection enforce valid transitions", async () => {
  const reconsider = await request(
    `/api/admin/applications/${rejectedApplicationId}/reconsider`,
    { method: "POST", cookie: adminCookie }
  );
  assert.equal(reconsider.status, 200, JSON.stringify(await json(reconsider.clone())));
  assert.equal((await json(reconsider)).application.status, "pending");
  assert.equal((await User.collection.findOne({ _id: pendingSellerId })).sellerStatus, "pending");

  const approve = await request(`/api/admin/applications/${rejectedApplicationId}/review`, {
    method: "PATCH",
    cookie: adminCookie,
    body: { status: "approved" },
  });
  assert.equal(approve.status, 200);
  assert.equal((await User.collection.findOne({ _id: pendingSellerId })).sellerStatus, "approved");

  const rejectSeller = await request(`/api/admin/sellers/${pendingSellerId}/status`, {
    method: "PATCH",
    cookie: adminCookie,
    body: { status: "rejected" },
  });
  assert.equal(rejectSeller.status, 200);
  assert.equal((await User.collection.findOne({ _id: pendingSellerId })).sellerStatus, "rejected");

  const duplicate = await request(`/api/admin/sellers/${pendingSellerId}/status`, {
    method: "PATCH",
    cookie: adminCookie,
    body: { status: "rejected" },
  });
  assert.equal(duplicate.status, 409);
});

test("listing status transitions and featured flag stay separate and validated", async () => {
  const invalid = await request(`/api/admin/listings/${pendingListingId}/status`, {
    method: "PATCH",
    cookie: adminCookie,
    body: { status: "sold" },
  });
  assert.equal(invalid.status, 400);

  const approve = await request(`/api/admin/listings/${pendingListingId}/status`, {
    method: "PATCH",
    cookie: adminCookie,
    body: { status: "approved" },
  });
  assert.equal(approve.status, 200);

  const feature = await request(`/api/admin/listings/${pendingListingId}/featured`, {
    method: "PATCH",
    cookie: adminCookie,
    body: { isFeatured: true },
  });
  assert.equal(feature.status, 200);
  assert.equal((await json(feature)).listing.isFeatured, true);

  const remove = await request(`/api/admin/listings/${pendingListingId}/status`, {
    method: "PATCH",
    cookie: adminCookie,
    body: { status: "rejected" },
  });
  assert.equal(remove.status, 200);
  assert.equal((await json(remove)).listing.isFeatured, false);

  const invalidFeature = await request(`/api/admin/listings/${pendingListingId}/featured`, {
    method: "PATCH",
    cookie: adminCookie,
    body: { isFeatured: true },
  });
  assert.equal(invalidFeature.status, 409);
});

test("order board transitions and provider-confirmed refunds persist correctly", async () => {
  const paid = await json(await request(`/api/admin/orders/${paidOrderId}`, { cookie: adminCookie }));
  assert.equal(paid.order.buyer.name, "dashbuyer");
  assert.equal(paid.order.seller.name, "dashseller");
  assert.equal(paid.order.payment.status, "paid");

  const skip = await request(`/api/admin/orders/${paidOrderId}/status`, {
    method: "PATCH",
    cookie: adminCookie,
    body: { status: "delivered" },
  });
  assert.equal(skip.status, 409);

  const shipped = await request(`/api/admin/orders/${paidOrderId}/status`, {
    method: "PATCH",
    cookie: adminCookie,
    body: { status: "shipped" },
  });
  assert.equal(shipped.status, 200);
  assert.equal((await json(shipped)).order.status, "shipped");

  const delivered = await request(`/api/admin/orders/${paidOrderId}/status`, {
    method: "PATCH",
    cookie: adminCookie,
    body: { status: "delivered" },
  });
  assert.equal(delivered.status, 200);

  const invalidCancel = await request(`/api/admin/orders/${paidOrderId}/status`, {
    method: "PATCH",
    cookie: adminCookie,
    body: { status: "cancelled" },
  });
  assert.equal(invalidCancel.status, 409);

  const refund = await request(`/api/admin/orders/${paidOrderId}/refund`, {
    method: "POST",
    cookie: adminCookie,
  });
  assert.equal(refund.status, 200, JSON.stringify(await json(refund.clone())));
  const refundBody = await json(refund);
  assert.equal(refundBody.order.status, "refunded");
  assert.equal(refundBody.order.paymentStatus, "refunded");
  assert.equal(refundCreated, 1);
  assert.equal((await Payment.findById(paidPaymentId)).status, "refunded");

  const cancelUnpaid = await request(`/api/admin/orders/${unpaidOrderId}/status`, {
    method: "PATCH",
    cookie: adminCookie,
    body: { status: "cancelled" },
  });
  assert.equal(cancelUnpaid.status, 200, JSON.stringify(await json(cancelUnpaid.clone())));
  assert.equal((await Order.findById(unpaidOrderId)).status, "cancelled");
});

test("transactions filter, summarize verified revenue and export CSV", async () => {
  const list = await request("/api/admin/transactions", {
    cookie: adminCookie,
    query: { status: "refunded", limit: 10 },
  });
  assert.equal(list.status, 200);
  const body = await json(list);
  assert.equal(body.transactions.length, 1);
  assert.equal(body.transactions[0].id, paidPaymentId);
  assert.equal(body.transactions[0].buyer.name, "dashbuyer");
  assert.equal(body.summary.totalRevenue, 0, "refunded payments are excluded from revenue");

  const all = await json(await request("/api/admin/transactions", { cookie: adminCookie }));
  assert.equal(all.pagination.total, 2);
  assert.ok(all.methods.includes("stripe"));

  const csvRes = await request("/api/admin/transactions/export", {
    cookie: adminCookie,
    query: { status: "refunded" },
  });
  assert.equal(csvRes.status, 200);
  assert.match(csvRes.headers.get("content-type"), /text\/csv/);
  const csv = await csvRes.text();
  assert.match(csv, /"Transaction ID","Order ID","Buyer","Seller","Amount"/);
  assert.match(csv, /cs_dash_/);
});

test("reviews can be searched, rated-filtered and removed with audit trail", async () => {
  const listed = await json(await request("/api/admin/reviews", {
    cookie: adminCookie,
    query: { rating: 4, q: "Quality dash" },
  }));
  assert.equal(listed.reviews.length, 1);
  assert.equal(listed.reviews[0].id, reviewId);
  assert.equal(listed.reviews[0].reviewer.name, "dashbuyer");
  assert.equal(listed.reviews[0].listing.title, "Approved dash item");

  const removed = await request(`/api/admin/reviews/${reviewId}`, {
    method: "DELETE",
    cookie: adminCookie,
  });
  assert.equal(removed.status, 200);
  assert.equal(await Review.findById(reviewId), null);

  const audit = await json(await request("/api/admin/audit-logs", {
    cookie: adminCookie,
    query: { targetType: "review", limit: 5 },
  }));
  assert.ok(audit.logs.some((log) => log.action === "review.delete" && log.targetId === reviewId));
  assert.ok(await AdminAuditLog.countDocuments({ action: "order.refund" }) > 0);
});
