import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { MongoMemoryServer } from "mongodb-memory-server";

process.env.MONGODB_URI ||= "mongodb://127.0.0.1:27017/admin_management_test";
process.env.BETTER_AUTH_SECRET ||= "test-only-secret-at-least-32-characters-long";
process.env.BETTER_AUTH_URL ||= "http://localhost:5000";
process.env.CLIENT_URL ||= "http://localhost:3000";

let mongod, server, base, auth, db, User, Category, SellerApplication, Listing, Order, Payment;
let backfillPendingApplications;
let adminCookie, buyerCookie, buyerId, sellerCookie, sellerId, pendingSellerCookie, rejectSellerCookie;
let pendingSellerId, pendingApplicationId, rejectSellerId, rejectApplicationId;
let staleApplicationId, usedCategoryId, spareCategoryId, lockedCategoryId;
let pendingListingId, approvedListingId, rejectedListingId;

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

const signUp = async (prefix, accountType, sellerDetails = {}) => {
  const res = await request("/api/auth/sign-up/email", {
    method: "POST",
    body: {
      name: prefix,
      email: `${prefix}-${Date.now()}-${Math.random()}@example.com`
        .replace(/[^a-zA-Z0-9@._-]/g, ""),
      password: "PassWord1",
      ...(accountType ? { accountType } : {}),
      ...(accountType === "sell"
        ? {
            businessName: sellerDetails.businessName || `${prefix} Shop`,
            businessDescription: sellerDetails.businessDescription || `Seller registration for ${prefix}.`,
            nidOrDocument: sellerDetails.nidOrDocument || `NID-${prefix}`,
          }
        : {}),
    },
  });
  assert.equal(res.status, 200, JSON.stringify(await json(res.clone())));
  const body = await json(res.clone());
  return { cookie: cookies(res), id: body.user.id, email: body.user.email };
};

before(async () => {
  mongod = await MongoMemoryServer.create({
    instance: { dbName: "admin_management_test" },
  });
  process.env.MONGODB_URI = mongod.getUri("admin_management_test");

  db = await import("../src/config/db.js");
  const authConfig = await import("../src/config/betterAuth.js");
  const appModule = await import("../src/app.js");
  const { seedAdmin } = await import("../src/services/seedAdmin.service.js");
  ({ backfillPendingSellerApplications: backfillPendingApplications } =
    await import("../src/services/buyer.service.js"));

  User = (await import("../src/models/User.js")).User;
  Category = (await import("../src/models/Category.js")).Category;
  SellerApplication = (await import("../src/models/SellerApplication.js")).SellerApplication;
  Listing = (await import("../src/models/Listing.js")).Listing;
  Order = (await import("../src/models/Order.js")).Order;
  Payment = (await import("../src/models/Payment.js")).Payment;

  await db.connectDB();
  auth = authConfig.createAuth(db.getDb());
  const app = appModule.createApp(auth);
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;

  await seedAdmin(auth, {
    name: "Platform Admin",
    email: "admin-management@example.com",
    password: "AdminPass1",
  });
  const adminSignIn = await request("/api/auth/sign-in/email", {
    method: "POST",
    body: { email: "admin-management@example.com", password: "AdminPass1" },
  });
  assert.equal(adminSignIn.status, 200);
  adminCookie = cookies(adminSignIn);

  const buyer = await signUp("buyerone");
  buyerCookie = buyer.cookie;
  buyerId = buyer.id;

  const seller = await signUp("sellerone", "sell");
  sellerCookie = seller.cookie;
  sellerId = seller.id;
  await User.collection.updateOne(
    { _id: sellerId },
    { $set: { sellerStatus: "approved" } }
  );

  const pending = await signUp("pendingseller", "sell", {
    businessName: "Pending Shop",
    businessDescription: "Handmade goods from a local workshop.",
    nidOrDocument: "NID-1001",
  });
  pendingSellerId = pending.id;
  pendingSellerCookie = pending.cookie;
  const firstApplication = await SellerApplication.findOne({ userId: pendingSellerId, status: "pending" });
  pendingApplicationId = String(firstApplication._id);

  const rejectSeller = await signUp("rejectseller", "sell", {
    businessName: "Reject Shop",
    businessDescription: "Second-hand goods from a local seller.",
    nidOrDocument: "NID-1002",
  });
  rejectSellerId = rejectSeller.id;
  rejectSellerCookie = rejectSeller.cookie;
  const rejectApplication = await SellerApplication.findOne({ userId: rejectSellerId, status: "pending" });
  rejectApplicationId = String(rejectApplication._id);

  const staleSeller = await signUp("staleseller", "sell", {
    businessName: "Stale Shop",
    businessDescription: "Previously approved outside the admin workflow.",
    nidOrDocument: "NID-1003",
  });
  const staleApplication = await SellerApplication.findOne({ userId: staleSeller.id, status: "pending" });
  staleApplicationId = String(staleApplication._id);
  await User.collection.updateOne(
    { _id: staleSeller.id },
    { $set: { sellerStatus: "approved" } }
  );

  const created = async (name) =>
    (await json(await request("/api/admin/categories", {
      method: "POST",
      cookie: adminCookie,
      body: { name, description: `${name} items` },
    }))).category.id;

  usedCategoryId = await created("Electronics");
  spareCategoryId = await created("Furniture");
  lockedCategoryId = await created("Vehicles");

  const makeListing = async (title) => {
    const res = await request("/api/seller/listings", {
      method: "POST",
      cookie: sellerCookie,
      body: {
        title,
        description: "Admin moderation test item",
        price: 25,
        categoryId: usedCategoryId,
        condition: "used",
        location: "Dhaka",
        images: [],
      },
    });
    assert.equal(res.status, 201, JSON.stringify(await json(res.clone())));
    return (await json(res.clone())).listing.id;
  };

  pendingListingId = await makeListing("Pending review item");
  approvedListingId = await makeListing("Approved item");
  rejectedListingId = await makeListing("Rejected item");
  await request(`/api/admin/listings/${approvedListingId}/review`, {
    method: "PATCH",
    cookie: adminCookie,
    body: { status: "approved" },
  });
  await request(`/api/admin/listings/${rejectedListingId}/review`, {
    method: "PATCH",
    cookie: adminCookie,
    body: { status: "rejected" },
  });
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (db) await db.disconnectDB();
  if (mongod) await mongod.stop();
});

test("admin APIs reject anonymous, buyer and seller callers", async () => {
  const endpoints = [
    ["/api/admin/categories", "GET"],
    ["/api/admin/categories", "POST"],
    ["/api/admin/applications", "GET"],
    ["/api/admin/users", "GET"],
    [`/api/admin/users/${sellerId}`, "GET"],
    [`/api/admin/users/${sellerId}/status`, "PATCH"],
    ["/api/admin/analytics", "GET"],
    ["/api/admin/listings", "GET"],
    [`/api/admin/listings/${pendingListingId}/review`, "PATCH"],
  ];

  for (const [path, method] of endpoints) {
    const body =
      method === "GET"
        ? undefined
        : method === "POST"
          ? { name: "Unauthorized" }
          : { status: "approved" };
    const anonymous = await request(path, { method, body });
    const buyer = await request(path, { method, body, cookie: buyerCookie });
    const seller = await request(path, { method, body, cookie: sellerCookie });
    assert.equal(anonymous.status, 401, `${method} ${path} anonymous`);
    assert.equal(buyer.status, 403, `${method} ${path} buyer`);
    assert.equal(seller.status, 403, `${method} ${path} seller`);
  }

  const status = await request("/api/admin/status", { cookie: adminCookie });
  assert.equal(status.status, 200);
  assert.equal((await json(status)).admin.role, "admin");
});

test("admin can create, list, update and deactivate categories", async () => {
  const duplicate = await request("/api/admin/categories", {
    method: "POST",
    cookie: adminCookie,
    body: { name: "Electronics" },
  });
  assert.equal(duplicate.status, 409);

  const invalid = await request("/api/admin/categories", {
    method: "POST",
    cookie: adminCookie,
    body: { name: "x", image: "not-a-url" },
  });
  assert.equal(invalid.status, 400);

  const updated = await request(`/api/admin/categories/${spareCategoryId}`, {
    method: "PATCH",
    cookie: adminCookie,
    body: { name: "Home & Furniture", description: "Updated" },
  });
  assert.equal(updated.status, 200);
  const updatedBody = await json(updated);
  assert.equal(updatedBody.category.name, "Home & Furniture");
  assert.equal(updatedBody.category.description, "Updated");

  const deactivated = await request(
    `/api/admin/categories/${spareCategoryId}/status`,
    { method: "PATCH", cookie: adminCookie, body: { isActive: false } }
  );
  assert.equal(deactivated.status, 200);
  assert.equal((await json(deactivated)).category.isActive, false);

  const inactiveList = await request("/api/admin/categories", {
    cookie: adminCookie,
    query: { isActive: "false", page: 1, limit: 10 },
  });
  assert.equal(inactiveList.status, 200);
  const inactiveBody = await json(inactiveList);
  assert.ok(inactiveBody.categories.some((c) => c.id === spareCategoryId));
  assert.ok(inactiveBody.categories.every((c) => c.isActive === false));

  const reactivated = await request(
    `/api/admin/categories/${spareCategoryId}/status`,
    { method: "PATCH", cookie: adminCookie, body: { isActive: true } }
  );
  assert.equal((await json(reactivated)).category.isActive, true);

  const paged = await request("/api/admin/categories", {
    cookie: adminCookie,
    query: { page: 2, limit: 2 },
  });
  assert.equal((await json(paged)).pagination.page, 2);
});

test("admin cannot delete a category referenced by listings but can delete an unused one", async () => {
  const blocked = await request(`/api/admin/categories/${usedCategoryId}`, {
    method: "DELETE",
    cookie: adminCookie,
  });
  assert.equal(blocked.status, 409);
  assert.match((await json(blocked)).error, /referenced by listings/);

  const removed = await request(`/api/admin/categories/${lockedCategoryId}`, {
    method: "DELETE",
    cookie: adminCookie,
  });
  assert.equal(removed.status, 200);

  const remaining = await json(
    await request("/api/admin/categories", {
      cookie: adminCookie,
      query: { limit: 50 },
    })
  );
  assert.ok(!remaining.categories.some((c) => c.id === lockedCategoryId));
  assert.equal(
    remaining.categories.find((c) => c.id === usedCategoryId).listingCount,
    3
  );
});

test("admin can list, filter, paginate and view seller applications", async () => {
  const res = await request("/api/admin/applications", {
    cookie: adminCookie,
    query: { status: "pending", page: 1, limit: 2 },
  });
  assert.equal(res.status, 200);
  const body = await json(res);
  assert.equal(body.pagination.limit, 2);
  assert.equal(body.applications.length, 2);
  assert.ok(body.applications.every((a) => a.status === "pending"));

  const detail = await request(`/api/admin/applications/${pendingApplicationId}`, {
    cookie: adminCookie,
  });
  assert.equal(detail.status, 200);
  const application = (await json(detail)).application;
  assert.equal(application.id, pendingApplicationId);
  assert.equal(application.businessName, "Pending Shop");
  assert.equal(application.user.id, pendingSellerId);
});

test("admin can search applications and browse all sellers by status", async () => {
  const searchedApplications = await request("/api/admin/applications", {
    cookie: adminCookie,
    query: { q: "Pending Shop", limit: 10 },
  });
  assert.equal(searchedApplications.status, 200);
  const applicationResults = await json(searchedApplications);
  assert.equal(applicationResults.applications.length, 1);
  assert.equal(applicationResults.applications[0].id, pendingApplicationId);

  assert.equal((await request("/api/admin/sellers")).status, 401);
  assert.equal((await request("/api/admin/sellers", { cookie: buyerCookie })).status, 403);
  assert.equal((await request("/api/admin/sellers", { cookie: sellerCookie })).status, 403);

  const firstPage = await request("/api/admin/sellers", {
    cookie: adminCookie,
    query: { page: 1, limit: 2 },
  });
  assert.equal(firstPage.status, 200);
  const sellers = await json(firstPage);
  assert.equal(sellers.pagination.total, 4);
  assert.equal(sellers.pagination.pages, 2);
  assert.equal(sellers.sellers.length, 2);
  assert.ok(sellers.sellers.every((seller) => seller.name && seller.email && seller.registeredAt));

  const approved = await json(await request("/api/admin/sellers", {
    cookie: adminCookie,
    query: { status: "approved", q: "sellerone", limit: 10 },
  }));
  assert.equal(approved.pagination.total, 1);
  assert.equal(approved.sellers[0].id, sellerId);
  assert.equal(approved.sellers[0].status, "approved");

  const pending = await json(await request("/api/admin/sellers", {
    cookie: adminCookie,
    query: { status: "pending", q: "pendingseller", limit: 10 },
  }));
  assert.equal(pending.pagination.total, 1);
  assert.equal(pending.sellers[0].id, pendingSellerId);
  assert.equal(pending.sellers[0].status, "pending");
});

test("admin can search users, filter by role, view details, and safely ban/unban", async () => {
  const adminStatus = await json(await request("/api/admin/status", { cookie: adminCookie }));
  const adminId = adminStatus.admin.id;
  const otherAdmin = await signUp("secondadmin");
  await User.collection.updateOne({ _id: otherAdmin.id }, { $set: { role: "admin" } });

  assert.equal((await request("/api/admin/users")).status, 401);
  assert.equal((await request("/api/admin/users", { cookie: buyerCookie })).status, 403);
  assert.equal((await request("/api/admin/users", { cookie: sellerCookie })).status, 403);

  const searched = await json(await request("/api/admin/users", {
    cookie: adminCookie,
    query: { role: "buyer", q: "buyerone", page: 1, limit: 5 },
  }));
  assert.equal(searched.pagination.total, 1);
  assert.equal(searched.users[0].id, buyerId);
  assert.equal(searched.users[0].role, "buyer");

  const adminPage = await json(await request("/api/admin/users", {
    cookie: adminCookie,
    query: { role: "admin", page: 1, limit: 1 },
  }));
  assert.equal(adminPage.pagination.total, 2);
  assert.equal(adminPage.pagination.pages, 2);
  assert.equal(adminPage.users.length, 1);

  const detailResponse = await request(`/api/admin/users/${buyerId}`, { cookie: adminCookie });
  assert.equal(detailResponse.status, 200);
  const detail = (await json(detailResponse)).user;
  assert.equal(detail.id, buyerId);
  assert.match(detail.email, /^buyerone-/);
  assert.equal(Object.hasOwn(detail, "password"), false);

  const invalidQuery = await request("/api/admin/users", {
    cookie: adminCookie,
    query: { role: "owner" },
  });
  assert.equal(invalidQuery.status, 400);
  assert.equal((await request("/api/admin/users/not-an-id", { cookie: adminCookie })).status, 400);

  const selfBan = await request(`/api/admin/users/${adminId}/status`, {
    method: "PATCH", cookie: adminCookie, body: { isBanned: true },
  });
  const otherAdminBan = await request(`/api/admin/users/${otherAdmin.id}/status`, {
    method: "PATCH", cookie: adminCookie, body: { isBanned: true },
  });
  const invalidStatus = await request(`/api/admin/users/${buyerId}/status`, {
    method: "PATCH", cookie: adminCookie, body: { isBanned: "yes" },
  });
  assert.equal(selfBan.status, 409);
  assert.equal(otherAdminBan.status, 409);
  assert.equal(invalidStatus.status, 400);

  const banned = await request(`/api/admin/users/${buyerId}/status`, {
    method: "PATCH", cookie: adminCookie, body: { isBanned: true },
  });
  assert.equal(banned.status, 200);
  assert.equal((await json(banned)).user.isBanned, true);
  assert.equal((await request("/api/me", { cookie: buyerCookie })).status, 403);

  const unbanned = await request(`/api/admin/users/${buyerId}/status`, {
    method: "PATCH", cookie: adminCookie, body: { isBanned: false },
  });
  assert.equal(unbanned.status, 200);
  assert.equal((await json(unbanned)).user.isBanned, false);
  assert.equal((await request("/api/me", { cookie: buyerCookie })).status, 200);
});

test("legacy pending sellers are backfilled once and become reviewable", async () => {
  const legacy = await signUp("legacyseller", "sell");
  const priorApplication = await SellerApplication.findOne({ userId: legacy.id, status: "pending" });
  assert.ok(priorApplication);
  await SellerApplication.deleteOne({ _id: priorApplication._id });
  await User.collection.updateOne(
    { _id: legacy.id },
    { $unset: { businessName: "", businessDescription: "", nidOrDocument: "" } }
  );

  assert.equal(await backfillPendingApplications(), 1);
  assert.equal(await backfillPendingApplications(), 0);

  const application = await SellerApplication.findOne({ userId: legacy.id, status: "pending" }).lean();
  assert.ok(application);
  assert.equal(application.legacyRegistration, true);
  assert.equal(application.nidOrDocument, "Not provided at registration");

  const listed = await json(await request("/api/admin/applications", {
    cookie: adminCookie,
    query: { q: "legacyseller", status: "pending" },
  }));
  assert.ok(listed.applications.some((item) => item.id === String(application._id)));

  const reviewed = await request(`/api/admin/applications/${application._id}/review`, {
    method: "PATCH",
    cookie: adminCookie,
    body: { status: "approved" },
  });
  assert.equal(reviewed.status, 200, JSON.stringify(await json(reviewed.clone())));
  const user = await User.collection.findOne({ _id: legacy.id });
  assert.equal(user.sellerStatus, "approved");
});

test("approving an application records reviewer details and syncs the applicant", async () => {
  const res = await request(
    `/api/admin/applications/${pendingApplicationId}/review`,
    { method: "PATCH", cookie: adminCookie, body: { status: "approved" } }
  );
  assert.equal(res.status, 200, JSON.stringify(await json(res.clone())));
  const application = (await json(res)).application;
  assert.equal(application.status, "approved");
  assert.ok(application.reviewedAt);
  assert.ok(application.reviewedBy);

  const admin = await json(await request("/api/admin/status", { cookie: adminCookie }));
  assert.equal(application.reviewedBy, admin.admin.id);
  assert.equal(application.user.sellerStatus, "approved");

  const stored = await User.collection.findOne({ _id: pendingSellerId });
  assert.equal(stored.sellerStatus, "approved");
  assert.equal(stored.role, "seller");
  assert.equal((await request("/api/seller/listings", { cookie: pendingSellerCookie })).status, 200);

  const pendingApp = await request("/api/admin/applications", {
    cookie: adminCookie,
    query: { status: "pending" },
  });
  assert.ok(
    !(await json(pendingApp)).applications.some(
      (a) => a.id === pendingApplicationId
    )
  );
});

test("duplicate, invalid and stale application reviews are rejected", async () => {
  const duplicate = await request(
    `/api/admin/applications/${pendingApplicationId}/review`,
    { method: "PATCH", cookie: adminCookie, body: { status: "rejected" } }
  );
  assert.equal(duplicate.status, 409);

  const invalidStatus = await request(
    `/api/admin/applications/${rejectApplicationId}/review`,
    { method: "PATCH", cookie: adminCookie, body: { status: "pending" } }
  );
  assert.equal(invalidStatus.status, 400);

  const invalidId = await request("/api/admin/applications/not-an-id/review", {
    method: "PATCH",
    cookie: adminCookie,
    body: { status: "approved" },
  });
  assert.equal(invalidId.status, 400);

  const missing = await request(
    "/api/admin/applications/000000000000000000000000/review",
    { method: "PATCH", cookie: adminCookie, body: { status: "approved" } }
  );
  assert.equal(missing.status, 404);

  const stale = await request(
    `/api/admin/applications/${staleApplicationId}/review`,
    { method: "PATCH", cookie: adminCookie, body: { status: "approved" } }
  );
  assert.equal(stale.status, 409);
});

test("rejecting an application syncs the applicant sellerStatus", async () => {
  const res = await request(
    `/api/admin/applications/${rejectApplicationId}/review`,
    { method: "PATCH", cookie: adminCookie, body: { status: "rejected" } }
  );
  assert.equal(res.status, 200, JSON.stringify(await json(res.clone())));
  assert.equal((await json(res)).application.status, "rejected");

  const stored = await User.collection.findOne({ _id: rejectSellerId });
  assert.equal(stored.sellerStatus, "rejected");
  assert.equal(stored.role, "seller");
  assert.equal((await request("/api/seller/listings", { cookie: rejectSellerCookie })).status, 403);

  const rejectedSellers = await json(await request("/api/admin/sellers", {
    cookie: adminCookie,
    query: { status: "rejected", q: "rejectseller" },
  }));
  assert.equal(rejectedSellers.pagination.total, 1);
  assert.equal(rejectedSellers.sellers[0].id, rejectSellerId);
  assert.equal(rejectedSellers.sellers[0].status, "rejected");

  const rejectedApplications = await json(await request("/api/admin/applications", {
    cookie: adminCookie,
    query: { status: "rejected", q: "rejectseller" },
  }));
  assert.equal(rejectedApplications.pagination.total, 1);
  assert.equal(rejectedApplications.applications[0].id, rejectApplicationId);
});

test("admin can list listings by status and view any listing", async () => {
  const pending = await json(
    await request("/api/admin/listings", {
      cookie: adminCookie,
      query: { status: "pending", limit: 50 },
    })
  );
  assert.ok(pending.listings.some((l) => l.id === pendingListingId));
  assert.ok(pending.listings.every((l) => l.status === "pending"));

  const approved = await json(
    await request("/api/admin/listings", {
      cookie: adminCookie,
      query: { status: "approved", limit: 50 },
    })
  );
  assert.ok(approved.listings.some((l) => l.id === approvedListingId));

  const rejected = await json(
    await request("/api/admin/listings", {
      cookie: adminCookie,
      query: { status: "rejected", limit: 50 },
    })
  );
  assert.ok(rejected.listings.some((l) => l.id === rejectedListingId));

  const detail = await request(`/api/admin/listings/${pendingListingId}`, {
    cookie: adminCookie,
  });
  assert.equal(detail.status, 200);
  assert.equal((await json(detail)).listing.id, pendingListingId);
});

test("listing reviews enforce valid transitions and validation", async () => {
  const secondReview = await request(
    `/api/admin/listings/${approvedListingId}/review`,
    { method: "PATCH", cookie: adminCookie, body: { status: "rejected" } }
  );
  assert.equal(secondReview.status, 409);

  const invalidStatus = await request(
    `/api/admin/listings/${pendingListingId}/review`,
    { method: "PATCH", cookie: adminCookie, body: { status: "sold" } }
  );
  assert.equal(invalidStatus.status, 400);

  const invalidId = await request("/api/admin/listings/bad-id/review", {
    method: "PATCH",
    cookie: adminCookie,
    body: { status: "approved" },
  });
  assert.equal(invalidId.status, 400);

  const approve = await request(
    `/api/admin/listings/${pendingListingId}/review`,
    { method: "PATCH", cookie: adminCookie, body: { status: "approved" } }
  );
  assert.equal(approve.status, 200);
  assert.equal((await json(approve)).listing.status, "approved");
});

test("only approved listings appear publicly", async () => {
  const browse = await json(await request("/api/listings", { query: { limit: 50 } }));
  const ids = browse.listings.map((listing) => listing.id);
  assert.ok(ids.includes(approvedListingId));
  assert.ok(ids.includes(pendingListingId));
  assert.ok(!ids.includes(rejectedListingId));

  const rejectedDetail = await request(`/api/listings/${rejectedListingId}`);
  assert.equal(rejectedDetail.status, 404);
});

test("marketplace analytics count users and listings and include revenue only from paid records", async () => {
  const makeOrder = (status, paymentStatus, amount) => Order.create({
    buyerId: buyerId,
    sellerId,
    listingId: approvedListingId,
    amount,
    status,
    paymentStatus,
    shippingAddress: "Analytics test address",
    listingTitle: "Approved item",
  });

  const paidOrder = await makeOrder("confirmed", "paid", 37);
  await Payment.create({
    orderId: paidOrder._id,
    transactionId: "analytics_verified_paid",
    amount: 37,
    method: "stripe",
    status: "paid",
  });

  const inconsistentPaidOrder = await makeOrder("confirmed", "paid", 125);
  await Payment.create({
    orderId: inconsistentPaidOrder._id,
    transactionId: "analytics_payment_not_paid",
    amount: 125,
    method: "stripe",
    status: "pending",
  });

  const unpaidOrder = await makeOrder("pending", "unpaid", 80);
  await Payment.create({
    orderId: unpaidOrder._id,
    transactionId: "analytics_unpaid",
    amount: 80,
    method: "stripe",
    status: "pending",
  });

  const failedOrder = await makeOrder("cancelled", "failed", 90);
  await Payment.create({
    orderId: failedOrder._id,
    transactionId: "analytics_failed",
    amount: 90,
    method: "stripe",
    status: "failed",
  });
  await Listing.updateOne({ _id: approvedListingId }, { $set: { status: "sold" } });

  const response = await request("/api/admin/analytics", { cookie: adminCookie });
  assert.equal(response.status, 200, JSON.stringify(await json(response.clone())));
  const analytics = await json(response);
  assert.equal(analytics.totals.users, await User.collection.countDocuments({}));
  assert.equal(
    analytics.totals.buyers,
    await User.collection.countDocuments({ role: { $in: ["buyer", "user"] } })
  );
  assert.equal(analytics.totals.sellers, await User.collection.countDocuments({ role: "seller" }));
  assert.equal(analytics.totals.listings, await Listing.countDocuments({}));
  assert.equal(analytics.totals.soldListings, await Listing.countDocuments({ status: "sold" }));
  assert.equal(analytics.totals.orders, await Order.countDocuments({}));
  assert.equal(analytics.totals.successfulRevenue, 37);
  assert.equal(analytics.totals.successfulPayments, 1);
  assert.equal(analytics.topSellingListings.length, 1);
  assert.equal(analytics.topSellingListings[0].listingId, approvedListingId);
  assert.equal(analytics.topSellingListings[0].unitsSold, 1);
  assert.equal(analytics.topSellingSellers.length, 1);
  assert.equal(analytics.topSellingSellers[0].sellerId, sellerId);
});
