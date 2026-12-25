import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { MongoMemoryServer } from "mongodb-memory-server";

process.env.MONGODB_URI ||= "mongodb://127.0.0.1:27017/admin_seed_test";
process.env.BETTER_AUTH_SECRET ||= "test-only-secret-at-least-32-characters-long";
process.env.BETTER_AUTH_URL ||= "http://localhost:5000";
process.env.CLIENT_URL ||= "http://localhost:3000";

let mongod, server, base, auth, db, User, seedAdmin;
let buyerCookie, sellerCookie;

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
  mongod = await MongoMemoryServer.create({ instance: { dbName: "admin_seed_test" } });
  process.env.MONGODB_URI = mongod.getUri("admin_seed_test");

  db = await import("../src/config/db.js");
  const authConfig = await import("../src/config/betterAuth.js");
  const appModule = await import("../src/app.js");
  User = (await import("../src/models/User.js")).User;
  seedAdmin = (await import("../src/services/seedAdmin.service.js")).seedAdmin;

  await db.connectDB();
  auth = authConfig.createAuth(db.getDb());
  const app = appModule.createApp(auth);
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;

  const buyerRes = await request("/api/auth/sign-up/email", {
    method: "POST",
    body: {
      name: "Regular Buyer",
      email: "existing-buyer@example.com",
      password: "PassWord1",
    },
  });
  assert.equal(buyerRes.status, 200);
  buyerCookie = cookies(buyerRes);

  const sellerRes = await request("/api/auth/sign-up/email", {
    method: "POST",
    body: {
      name: "Approved Seller",
      email: "existing-seller@example.com",
      password: "PassWord1",
      accountType: "sell",
      businessName: "Existing Seller Shop",
      businessDescription: "A seller application created during direct registration.",
      nidOrDocument: "NID-EXISTING-SELLER",
    },
  });
  assert.equal(sellerRes.status, 200);
  sellerCookie = cookies(sellerRes);
  const sellerId = (await json(sellerRes)).user.id;
  await User.collection.updateOne(
    { _id: sellerId },
    { $set: { sellerStatus: "approved" } }
  );
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (db) await db.disconnectDB();
  if (mongod) await mongod.stop();
});

test("seedAdmin validates env inputs and refuses to promote an existing non-admin email", async () => {
  await assert.rejects(
    () => seedAdmin(auth, { name: "", email: "bad", password: "weak" }),
    /Invalid admin seed configuration/
  );

  await assert.rejects(
    () =>
      seedAdmin(auth, {
        name: "Takeover",
        email: "existing-buyer@example.com",
        password: "PassWord1",
      }),
    /already exists with role/
  );
});

test("seedAdmin creates one admin via BetterAuth and prevents duplicate admins", async () => {
  const credentials = {
    name: "Platform Admin",
    email: "admin-init@example.com",
    password: "AdminPass1",
  };

  const first = await seedAdmin(auth, credentials);
  assert.equal(first.created, true);
  assert.equal(first.admin.role, "admin");
  assert.equal(first.admin.email, "admin-init@example.com");

  const second = await seedAdmin(auth, {
    name: "Second Admin",
    email: "another-admin@example.com",
    password: "AdminPass2",
  });
  assert.equal(second.created, false);
  assert.equal(second.reason, "admin-exists");
  assert.equal(second.admin.email, "admin-init@example.com");

  const adminCount = await User.collection.countDocuments({ role: "admin" });
  assert.equal(adminCount, 1);
});

test("seeded admin logs in and accesses admin-only RBAC routes while others are denied", async () => {
  const unauth = await request("/api/admin/status");
  assert.equal(unauth.status, 401);

  const buyerDenied = await request("/api/admin/status", { cookie: buyerCookie });
  assert.equal(buyerDenied.status, 403);

  const sellerDenied = await request("/api/admin/status", { cookie: sellerCookie });
  assert.equal(sellerDenied.status, 403);

  const loginRes = await request("/api/auth/sign-in/email", {
    method: "POST",
    body: { email: "admin-init@example.com", password: "AdminPass1" },
  });
  assert.equal(loginRes.status, 200, JSON.stringify(await json(loginRes.clone())));

  const loginBody = await json(loginRes);
  assert.equal(loginBody.user.role, "admin");
  const adminCookie = cookies(loginRes);

  const meRes = await request("/api/me", { cookie: adminCookie });
  assert.equal(meRes.status, 200);
  assert.equal((await json(meRes)).user.role, "admin");

  const statusByCookie = await request("/api/admin/status", { cookie: adminCookie });
  assert.equal(statusByCookie.status, 200);
  assert.equal((await json(statusByCookie)).admin.role, "admin");

  const tokenRes = await request("/api/auth/token", { cookie: adminCookie });
  assert.equal(tokenRes.status, 200);
  const token = (await json(tokenRes)).token;
  assert.ok(token);

  const statusByJwt = await request("/api/admin/status", { token });
  assert.equal(statusByJwt.status, 200);
  assert.equal((await json(statusByJwt)).admin.email, "admin-init@example.com");
});
