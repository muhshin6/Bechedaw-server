import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { MongoMemoryServer } from "mongodb-memory-server";

process.env.MONGODB_URI ||= "mongodb://127.0.0.1:27017/buyer_application_test";
process.env.BETTER_AUTH_SECRET ||= "test-only-secret-at-least-32-characters-long";
process.env.BETTER_AUTH_URL ||= "http://localhost:5000";
process.env.CLIENT_URL ||= "http://localhost:3000";

let mongod, server, base, auth, db, User, Category, SellerApplication;
let adminCookie, adminId, buyerACookie, buyerAId, buyerBId, buyerBCookie, sellerCookie;
let categoryId, firstApplicationId, buyerBApplicationId, directSellerId, directSellerApplicationId;

const validApplication = {
  businessName: "Home Treasures",
  businessDescription: "Curated second-hand home goods from my neighborhood.",
  nidOrDocument: "NID-123456789",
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

const request = (path, { method = "GET", body, cookie } = {}) =>
  fetch(`${base}${path}`, {
    method,
    redirect: "manual",
    headers: {
      origin: "http://localhost:3000",
      ...(body ? { "content-type": "application/json" } : {}),
      ...(cookie ? { cookie } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });

const signUp = async (prefix, accountType) => {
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
            businessName: `${prefix} Shop`,
            businessDescription: `Seller registration for ${prefix}.`,
            nidOrDocument: `NID-${prefix}`,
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
    instance: { dbName: "buyer_application_test" },
  });
  process.env.MONGODB_URI = mongod.getUri("buyer_application_test");

  db = await import("../src/config/db.js");
  const authConfig = await import("../src/config/betterAuth.js");
  const appModule = await import("../src/app.js");
  const { seedAdmin } = await import("../src/services/seedAdmin.service.js");

  User = (await import("../src/models/User.js")).User;
  Category = (await import("../src/models/Category.js")).Category;
  SellerApplication = (await import("../src/models/SellerApplication.js")).SellerApplication;

  await db.connectDB();
  auth = authConfig.createAuth(db.getDb());
  const app = appModule.createApp(auth);
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;

  await seedAdmin(auth, {
    name: "Review Admin",
    email: "review-admin@example.com",
    password: "AdminPass1",
  });
  const adminSignIn = await request("/api/auth/sign-in/email", {
    method: "POST",
    body: { email: "review-admin@example.com", password: "AdminPass1" },
  });
  assert.equal(adminSignIn.status, 200);
  adminCookie = cookies(adminSignIn);
  adminId = (await json(await request("/api/admin/status", { cookie: adminCookie }))).admin.id;

  const buyerA = await signUp("buyera");
  buyerACookie = buyerA.cookie;
  buyerAId = buyerA.id;

  const buyerB = await signUp("buyerb");
  buyerBCookie = buyerB.cookie;
  buyerBId = buyerB.id;

  const directSeller = await signUp("sellerone", "sell");
  directSellerId = directSeller.id;
  sellerCookie = directSeller.cookie;
  const directApplication = await SellerApplication.findOne({
    userId: directSeller.id,
    status: "pending",
  }).lean();
  directSellerApplicationId = String(directApplication._id);
  categoryId = String((await Category.create({ name: "General" }))._id);
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (db) await db.disconnectDB();
  if (mongod) await mongod.stop();
});

test("buyer application endpoints reject anonymous, seller and admin callers", async () => {
  for (const path of ["/api/buyer/applications", "/api/buyer/applications/current"]) {
    assert.equal((await request(path)).status, 401, `${path} anonymous`);
    assert.equal((await request(path, { cookie: sellerCookie })).status, 403, `${path} seller`);
    assert.equal((await request(path, { cookie: adminCookie })).status, 403, `${path} admin`);
  }

  const anonPost = await request("/api/buyer/applications", {
    method: "POST",
    body: validApplication,
  });
  const sellerPost = await request("/api/buyer/applications", {
    method: "POST",
    cookie: sellerCookie,
    body: validApplication,
  });
  const adminPost = await request("/api/buyer/applications", {
    method: "POST",
    cookie: adminCookie,
    body: validApplication,
  });
  assert.equal(anonPost.status, 401);
  assert.equal(sellerPost.status, 403);
  assert.equal(adminPost.status, 403);
  const directApplication = await SellerApplication.findById(directSellerApplicationId).lean();
  assert.equal(directApplication.status, "pending");
  assert.equal(String(directApplication.userId), directSellerId);

  assert.equal(
    (await request("/api/buyer/applications/current", { method: "DELETE" })).status,
    401
  );
  assert.equal(
    (await request("/api/buyer/applications/current", {
      method: "DELETE", cookie: sellerCookie,
    })).status,
    403
  );
  assert.equal(
    (await request("/api/buyer/applications/current", {
      method: "DELETE", cookie: adminCookie,
    })).status,
    403
  );
});

test("invalid application data is rejected and client-controlled fields are ignored", async () => {
  const short = await request("/api/buyer/applications", {
    method: "POST",
    cookie: buyerACookie,
    body: { businessName: "x", businessDescription: "too short", nidOrDocument: "" },
  });
  assert.equal(short.status, 400);

  const missing = await request("/api/buyer/applications", {
    method: "POST",
    cookie: buyerACookie,
    body: { businessName: "Only name" },
  });
  assert.equal(missing.status, 400);

  const injected = await request("/api/buyer/applications", {
    method: "POST",
    cookie: buyerACookie,
    body: {
      ...validApplication,
      role: "admin",
      status: "approved",
      sellerStatus: "approved",
      userId: adminId,
      reviewedBy: adminId,
    },
  });
  assert.equal(injected.status, 201, JSON.stringify(await json(injected.clone())));
  const application = (await json(injected)).application;
  firstApplicationId = application.id;
  assert.equal(application.status, "pending");
  assert.equal(application.userId, buyerAId);
  assert.equal(application.reviewedBy, null);
  assert.equal(application.pendingUserId, undefined);
  assert.equal((await json(await request("/api/me", { cookie: buyerACookie }))).user.role, "buyer");

  const stored = await SellerApplication.findById(firstApplicationId).lean();
  assert.equal(stored.status, "pending");
  assert.equal(String(stored.userId), buyerAId);
  assert.equal(stored.reviewedBy, null);
});

test("duplicate pending applications are blocked and pending buyers gain no seller access", async () => {
  const duplicate = await request("/api/buyer/applications", {
    method: "POST",
    cookie: buyerACookie,
    body: validApplication,
  });
  assert.equal(duplicate.status, 409);
  assert.match((await json(duplicate)).error, /pending seller application/);

  const current = await request("/api/buyer/applications/current", { cookie: buyerACookie });
  assert.equal(current.status, 200);
  assert.equal((await json(current)).application.id, firstApplicationId);

  const me = await json(await request("/api/me", { cookie: buyerACookie }));
  assert.equal(me.user.role, "buyer");
  assert.notEqual(me.user.sellerStatus, "approved");

  assert.equal((await request("/api/seller/listings", { cookie: buyerACookie })).status, 403);
  const createListing = await request("/api/seller/listings", {
    method: "POST",
    cookie: buyerACookie,
    body: {
      title: "Premature listing",
      price: 10,
      categoryId,
      condition: "used",
      images: [],
    },
  });
  assert.equal(createListing.status, 403);
});

test("buyer can cancel only their pending seller application", async () => {
  const applicant = await signUp("cancelapp");
  const submitted = await request("/api/buyer/applications", {
    method: "POST",
    cookie: applicant.cookie,
    body: validApplication,
  });
  assert.equal(submitted.status, 201);
  const application = (await json(submitted)).application;

  const anotherBuyerCancel = await request("/api/buyer/applications/current", {
    method: "DELETE",
    cookie: buyerBCookie,
  });
  assert.equal(anotherBuyerCancel.status, 404);
  assert.ok(await SellerApplication.findById(application.id));

  const cancelled = await request("/api/buyer/applications/current", {
    method: "DELETE",
    cookie: applicant.cookie,
  });
  assert.equal(cancelled.status, 200, JSON.stringify(await json(cancelled.clone())));
  assert.deepEqual(await json(cancelled), {
    cancelled: true,
    applicationId: application.id,
  });
  assert.equal(await SellerApplication.countDocuments({ _id: application.id }), 0);
  assert.equal(
    (await json(await request("/api/buyer/applications/current", {
      cookie: applicant.cookie,
    }))).application,
    null
  );
  assert.equal(
    (await json(await request("/api/me", { cookie: applicant.cookie }))).user.role,
    "buyer"
  );

  const repeated = await request("/api/buyer/applications/current", {
    method: "DELETE",
    cookie: applicant.cookie,
  });
  assert.equal(repeated.status, 404);
});

test("buyers cannot review applications and admins see buyer applicants", async () => {
  const selfReview = await request(
    `/api/admin/applications/${firstApplicationId}/review`,
    {
      method: "PATCH",
      cookie: buyerACookie,
      body: { status: "approved" },
    }
  );
  assert.equal(selfReview.status, 403);

  const list = await json(
    await request("/api/admin/applications?status=pending", { cookie: adminCookie })
  );
  assert.ok(list.applications.some((a) => a.id === firstApplicationId));
  assert.ok(list.applications.some((a) => a.id === directSellerApplicationId));
  const target = list.applications.find((a) => a.id === firstApplicationId);
  assert.equal(target.user.role, "buyer");
  assert.equal(target.businessName, validApplication.businessName);
});

test("admin approval promotes the buyer and seller-only APIs work", async () => {
  const review = await request(
    `/api/admin/applications/${firstApplicationId}/review`,
    { method: "PATCH", cookie: adminCookie, body: { status: "approved" } }
  );
  assert.equal(review.status, 200, JSON.stringify(await json(review.clone())));
  const application = (await json(review)).application;
  assert.equal(application.status, "approved");
  assert.equal(application.reviewedBy, adminId);
  assert.ok(application.reviewedAt);
  assert.equal(application.user.role, "seller");
  assert.equal(application.user.sellerStatus, "approved");

  const cannotCancelApproved = await request("/api/buyer/applications/current", {
    method: "DELETE",
    cookie: buyerACookie,
  });
  assert.equal(cannotCancelApproved.status, 403);
  assert.equal((await SellerApplication.findById(firstApplicationId)).status, "approved");

  const me = await json(await request("/api/me", { cookie: buyerACookie }));
  assert.equal(me.user.role, "seller");
  assert.equal(me.user.sellerStatus, "approved");

  assert.equal((await request("/api/seller/listings", { cookie: buyerACookie })).status, 200);
  const listing = await request("/api/seller/listings", {
    method: "POST",
    cookie: buyerACookie,
    body: {
      title: "Approved seller item",
      price: 25,
      categoryId,
      condition: "used",
      images: [],
    },
  });
  assert.equal(listing.status, 201, JSON.stringify(await json(listing.clone())));
  assert.equal((await json(listing)).listing.status, "pending");

  assert.equal((await request("/api/buyer/applications", { cookie: buyerACookie })).status, 403);
});

test("admin rejection keeps the buyer role, records review metadata and allows re-application", async () => {
  const submitted = await request("/api/buyer/applications", {
    method: "POST",
    cookie: buyerBCookie,
    body: {
      businessName: "Second Chance Shop",
      businessDescription: "A second application from another buyer account.",
      nidOrDocument: "NID-987654321",
    },
  });
  assert.equal(submitted.status, 201, JSON.stringify(await json(submitted.clone())));
  buyerBApplicationId = (await json(submitted)).application.id;

  const review = await request(
    `/api/admin/applications/${buyerBApplicationId}/review`,
    { method: "PATCH", cookie: adminCookie, body: { status: "rejected" } }
  );
  assert.equal(review.status, 200, JSON.stringify(await json(review.clone())));
  const application = (await json(review)).application;
  assert.equal(application.status, "rejected");
  assert.equal(application.reviewedBy, adminId);
  assert.ok(application.reviewedAt);
  assert.equal(application.user.role, "buyer");

  const me = await json(await request("/api/me", { cookie: buyerBCookie }));
  assert.equal(me.user.role, "buyer");
  assert.equal(me.user.sellerStatus, "rejected");
  assert.equal((await request("/api/seller/listings", { cookie: buyerBCookie })).status, 403);

  const reapply = await request("/api/buyer/applications", {
    method: "POST",
    cookie: buyerBCookie,
    body: validApplication,
  });
  assert.equal(reapply.status, 201, JSON.stringify(await json(reapply.clone())));
  assert.notEqual((await json(reapply)).application.id, buyerBApplicationId);
});

test("existing account data is preserved across the workflow", async () => {
  const buyerAStored = await User.collection.findOne({ _id: buyerAId });
  assert.equal(buyerAStored.role, "seller");
  assert.equal(buyerAStored.sellerStatus, "approved");
  assert.equal(buyerAStored.name, "buyera");
  assert.ok(buyerAStored.email.endsWith("@example.com"));

  const buyerBStored = await User.collection.findOne({ _id: buyerBId });
  assert.equal(buyerBStored.role, "buyer");
  assert.equal(buyerBStored.name, "buyerb");

  const adminStored = await User.collection.findOne({ email: "review-admin@example.com" });
  assert.equal(adminStored.role, "admin");

  assert.equal(await SellerApplication.countDocuments({ status: "pending" }), 2);
});
