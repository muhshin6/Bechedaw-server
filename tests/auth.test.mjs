import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import express from "express";
import { MongoMemoryServer } from "mongodb-memory-server";

process.env.MONGODB_URI ||= "mongodb://127.0.0.1:27017/bechedaw_test";
process.env.BETTER_AUTH_SECRET ||= "test-only-secret-at-least-32-characters-long";
process.env.BETTER_AUTH_URL ||= "http://localhost:5000";
process.env.CLIENT_URL ||= "http://localhost:3000";

let mongod, server, base, auth, db, User, SellerApplication, requireAuth, requireRole, requireBuyer, requireApprovedSeller;
let createRegistrationApplication;
let buyerEmail, sellerCookie;

const json = async (res) => {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

const cookies = (res) => {
  const values = res.headers.getSetCookie?.() ?? [];
  if (values.length) {
    return values.map((value) => value.split(";")[0]).join("; ");
  }
  return (res.headers.get("set-cookie") || "").split(";")[0];
};

const request = (path, { method = "GET", body, cookie, token } = {}) =>
  fetch(`${base}${path}`, {
    method,
    redirect: "manual",
    headers: {
      origin: "http://localhost:3000",
      ...(body ? { "content-type": "application/json" } : {}),
      ...(cookie ? { cookie } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });

before(async () => {
  mongod = await MongoMemoryServer.create({ instance: { dbName: "bechedaw_test" } });
  process.env.MONGODB_URI = mongod.getUri("bechedaw_test");

  db = await import("../src/config/db.js");
  const authConfig = await import("../src/config/betterAuth.js");
  const appModule = await import("../src/app.js");
  const userModel = await import("../src/models/User.js");
  const middleware = await import("../src/middlewares/auth.middleware.js");

  User = userModel.User;
  SellerApplication = (await import("../src/models/SellerApplication.js")).SellerApplication;
  ({ createRegistrationApplication } = await import("../src/services/buyer.service.js"));
  requireAuth = middleware.requireAuth;
  requireRole = middleware.requireRole;
  requireBuyer = middleware.requireBuyer;
  requireApprovedSeller = middleware.requireApprovedSeller;

  await db.connectDB();
  auth = authConfig.createAuth(db.getDb());

  const app = appModule.createApp(auth, (instance) => {
    instance.get(
      "/api/_test/buyer",
      requireAuth(auth),
      requireBuyer,
      (_req, res) => res.json({ ok: true })
    );
    instance.get(
      "/api/_test/seller",
      requireAuth(auth),
      requireApprovedSeller,
      (_req, res) => res.json({ ok: true })
    );
    instance.get(
      "/api/_test/admin",
      requireAuth(auth),
      requireRole("admin"),
      (_req, res) => res.json({ ok: true })
    );
  });

  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (db) await db.disconnectDB();
  if (mongod) await mongod.stop();
});

test("sign-up rejects client-supplied role and approval", async () => {
  const adminAttempt = await request("/api/auth/sign-up/email", {
    method: "POST",
    body: {
      name: "Intruder",
      email: `intruder-${Date.now()}@example.com`,
      password: "PassWord1",
      role: "admin",
      sellerStatus: "approved",
      isBanned: true,
    },
  });

  assert.equal(adminAttempt.status, 400, JSON.stringify(await json(adminAttempt.clone())));

  const sellerEmail = `fakeseller-${Date.now()}@example.com`;
  const sellerAttempt = await request("/api/auth/sign-up/email", {
    method: "POST",
    body: {
      name: "Fake Seller",
      email: sellerEmail,
      password: "PassWord1",
      role: "seller",
    },
  });

  if (sellerAttempt.status === 200) {
    const sellerBody = await json(sellerAttempt);
    assert.equal(sellerBody.user.role, "buyer");
    const dbUser = await User.findOne({ email: sellerEmail }).lean();
    assert.equal(dbUser.role, "buyer");
  } else {
    assert.equal(sellerAttempt.status, 400);
  }

  const adminOnlyEmail = `fakeadmin-${Date.now()}@example.com`;
  const adminOnlyAttempt = await request("/api/auth/sign-up/email", {
    method: "POST",
    body: {
      name: "Fake Admin",
      email: adminOnlyEmail,
      password: "PassWord1",
      role: "admin",
    },
  });

  if (adminOnlyAttempt.status === 200) {
    const adminBody = await json(adminOnlyAttempt);
    assert.equal(adminBody.user.role, "buyer");
    const dbUser = await User.findOne({ email: adminOnlyEmail }).lean();
    assert.equal(dbUser.role, "buyer");
  } else {
    assert.equal(adminOnlyAttempt.status, 400);
  }
});

test("buyer sign-up defaults to an unbanned buyer", async () => {
  assert.equal(User.schema.path("role").options.default, "buyer");
  assert.deepEqual(User.schema.path("role").enumValues, ["admin", "buyer", "seller"]);

  buyerEmail = `buyer-${Date.now()}@example.com`;
  const res = await request("/api/auth/sign-up/email", {
    method: "POST",
    body: { name: "Buyer", email: buyerEmail, password: "PassWord1" },
  });

  assert.equal(res.status, 200, JSON.stringify(await json(res.clone())));
  const user = await User.findOne({ email: buyerEmail }).lean();
  assert.equal(user.role, "buyer");
  assert.notEqual(user.sellerStatus, "approved");
  assert.equal(user.isBanned, false);
});

test("weak password is rejected", async () => {
  const res = await request("/api/auth/sign-up/email", {
    method: "POST",
    body: {
      name: "Weak",
      email: `weak-${Date.now()}@example.com`,
      password: "alllowercase",
    },
  });
  assert.equal(res.status, 400);
});

test("direct seller registration requires the details needed for its application", async () => {
  const email = `missing-seller-details-${Date.now()}@example.com`;
  const res = await request("/api/auth/sign-up/email", {
    method: "POST",
    body: { name: "Incomplete Seller", email, password: "PassWord1", accountType: "sell" },
  });
  assert.equal(res.status, 400);
  assert.equal(await User.collection.countDocuments({ email }), 0);
});

test("sell registration creates a pending seller who cannot access seller routes", async () => {
  const email = `seller-${Date.now()}@example.com`;
  const res = await request("/api/auth/sign-up/email", {
    method: "POST",
    body: {
      name: "Seller",
      email,
      password: "PassWord1",
      accountType: "sell",
      businessName: "Seller Shop",
      businessDescription: "A small neighborhood seller registration.",
      nidOrDocument: "NID-SELLER-100",
    },
  });

  assert.equal(res.status, 200, JSON.stringify(await json(res.clone())));
  sellerCookie = cookies(res);
  assert.ok(sellerCookie, "sign-up should set a session cookie");

  const user = await User.findOne({ email }).lean();
  assert.equal(user.role, "seller");
  assert.equal(user.sellerStatus, "pending");
  const application = await SellerApplication.findOne({ userId: user._id }).lean();
  assert.ok(application);
  assert.equal(application.status, "pending");
  assert.equal(String(application.userId), String(user._id));
  assert.equal(application.businessName, "Seller Shop");
  assert.equal(await SellerApplication.countDocuments({ userId: application.userId }), 1);
  const retried = await createRegistrationApplication(user._id, {
    businessName: "Duplicate Shop",
    businessDescription: "A retry should preserve the original seller application.",
    nidOrDocument: "NID-RETRY",
  });
  assert.equal(retried.id, String(application._id));
  assert.equal(await SellerApplication.countDocuments({ userId: application.userId }), 1);

  const blocked = await request("/api/_test/seller", { cookie: sellerCookie });
  assert.equal(blocked.status, 403);
});

test("approved seller can access seller routes but not buyer or admin routes", async () => {
  await User.updateOne(
    { role: "seller", sellerStatus: "pending" },
    { $set: { sellerStatus: "approved" } }
  );

  const res = await request("/api/_test/seller", { cookie: sellerCookie });
  assert.equal(res.status, 200);
  assert.equal((await json(res)).ok, true);

  const buyerRoute = await request("/api/_test/buyer", { cookie: sellerCookie });
  const adminRoute = await request("/api/_test/admin", { cookie: sellerCookie });
  assert.equal(buyerRoute.status, 403);
  assert.equal(adminRoute.status, 403);
});

test("buyer accesses buyer routes, cannot access admin/seller routes, and cannot self-escalate", async () => {
  const signIn = await request("/api/auth/sign-in/email", {
    method: "POST",
    body: { email: buyerEmail, password: "PassWord1" },
  });
  assert.equal(signIn.status, 200, JSON.stringify(await json(signIn.clone())));
  const cookie = cookies(signIn);

  const buyer = await request("/api/_test/buyer", { cookie });
  const admin = await request("/api/_test/admin", { cookie });
  const seller = await request("/api/_test/seller", { cookie });
  assert.equal(buyer.status, 200);
  assert.equal(admin.status, 403);
  assert.equal(seller.status, 403);

  const escalate = await request("/api/auth/update-user", {
    method: "POST",
    cookie,
    body: { role: "admin" },
  });
  assert.equal(escalate.status, 400);

  const me = await request("/api/me", { cookie });
  assert.equal(me.status, 200);
  assert.equal((await json(me)).user.role, "buyer");
});

test("session cookie and BetterAuth-verified JWT both authenticate", async () => {
  const signIn = await request("/api/auth/sign-in/email", {
    method: "POST",
    body: { email: buyerEmail, password: "PassWord1" },
  });
  const cookie = cookies(signIn);

  const me = await request("/api/me", { cookie });
  assert.equal(me.status, 200);
  assert.equal((await json(me)).user.email, buyerEmail);

  const tokenRes = await request("/api/auth/token", { cookie });
  assert.equal(tokenRes.status, 200);
  const token = (await json(tokenRes)).token;
  assert.ok(token);

  const viaJwt = await request("/api/me", { token });
  assert.equal(viaJwt.status, 200);
  assert.equal((await json(viaJwt)).user.email, buyerEmail);

  const tampered = await request("/api/me", { token: `${token.slice(0, -3)}aaa` });
  assert.equal(tampered.status, 401);
});

test("banned account is rejected", async () => {
  await User.updateOne({ email: buyerEmail }, { $set: { isBanned: true } });
  const signIn = await request("/api/auth/sign-in/email", {
    method: "POST",
    body: { email: buyerEmail, password: "PassWord1" },
  });
  const res = await request("/api/me", { cookie: cookies(signIn) });
  assert.equal(res.status, 403);
});

test("logout invalidates the session", async () => {
  const email = `logout-${Date.now()}@example.com`;
  const signup = await request("/api/auth/sign-up/email", {
    method: "POST",
    body: { name: "Logout", email, password: "PassWord1" },
  });
  const cookie = cookies(signup);

  const out = await request("/api/auth/sign-out", { method: "POST", cookie });
  assert.equal(out.status, 200);

  const me = await request("/api/me", { cookie });
  assert.equal(me.status, 401);
});

test("duplicate email registration is rejected and unique index exists", async () => {
  const indexes = await db.getDb().collection("users").indexes();
  assert.ok(
    indexes.some((idx) => idx.key?.email === 1 && idx.unique === true),
    "users.email should have a unique index"
  );

  const duplicate = await request("/api/auth/sign-up/email", {
    method: "POST",
    body: { name: "Duplicate", email: buyerEmail, password: "PassWord1" },
  });
  assert.ok(duplicate.status >= 400 && duplicate.status < 500);
});

test("legacy user role keeps its stored value and gains buyer-only RBAC", async () => {
  const email = `legacy-${Date.now()}@example.com`;
  const signup = await request("/api/auth/sign-up/email", {
    method: "POST",
    body: { name: "Legacy User", email, password: "PassWord1" },
  });
  assert.equal(signup.status, 200);

  // Simulate an account created before the default role changed to "buyer".
  // Use the native driver because BetterAuth stores string IDs in `_id`.
  await User.collection.updateOne({ email }, { $set: { role: "user" } });

  const signIn = await request("/api/auth/sign-in/email", {
    method: "POST",
    body: { email, password: "PassWord1" },
  });
  assert.equal(signIn.status, 200, JSON.stringify(await json(signIn.clone())));
  const cookie = cookies(signIn);
  assert.equal((await json(signIn.clone())).user.role, "user");

  const me = await request("/api/me", { cookie });
  assert.equal(me.status, 200);
  assert.equal((await json(me)).user.role, "user");

  const stillLegacy = await User.collection.findOne({ email });
  assert.equal(stillLegacy.role, "user", "sign-in must not rewrite stored roles");

  const buyerRoute = await request("/api/_test/buyer", { cookie });
  const sellerRoute = await request("/api/_test/seller", { cookie });
  const adminRoute = await request("/api/_test/admin", { cookie });
  assert.equal(buyerRoute.status, 200);
  assert.equal(sellerRoute.status, 403);
  assert.equal(adminRoute.status, 403);
  const stillLegacyAfterRequests = await User.collection.findOne({ email });
  assert.equal(stillLegacyAfterRequests.role, "user");
});
