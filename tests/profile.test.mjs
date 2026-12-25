import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import express from "express";
import { MongoMemoryServer } from "mongodb-memory-server";

process.env.MONGODB_URI ||= "mongodb://127.0.0.1:27017/bechedaw_profile_test";
process.env.BETTER_AUTH_SECRET ||= "test-only-secret-at-least-32-characters-long";
process.env.BETTER_AUTH_URL ||= "http://localhost:5000";
process.env.CLIENT_URL ||= "http://localhost:3000";

let mongod, server, base, db;
let cookie = "";

const json = async (res) => {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

const request = (path, { method = "GET", body, withCookie = true } = {}) =>
  fetch(`${base}${path}`, {
    method,
    redirect: "manual",
    headers: {
      origin: "http://localhost:3000",
      ...(body ? { "content-type": "application/json" } : {}),
      ...(withCookie && cookie ? { cookie } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });

before(async () => {
  mongod = await MongoMemoryServer.create({ instance: { dbName: "bechedaw_profile_test" } });
  process.env.MONGODB_URI = mongod.getUri("bechedaw_profile_test");

  db = await import("../src/config/db.js");
  const authConfig = await import("../src/config/betterAuth.js");
  const appModule = await import("../src/app.js");

  await db.connectDB();
  const auth = authConfig.createAuth(db.getDb());
  const app = appModule.createApp(auth);

  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (db) await db.disconnectDB();
  if (mongod) await mongod.stop();
});

test("GET and PATCH /api/me require authentication", async () => {
  const getRes = await request("/api/me", { withCookie: false });
  assert.equal(getRes.status, 401);

  const patchRes = await request("/api/me", {
    method: "PATCH",
    body: { name: "Nobody" },
    withCookie: false,
  });
  assert.equal(patchRes.status, 401);

  const signUp = await request("/api/auth/sign-up/email", {
    method: "POST",
    body: {
      name: "Original Name",
      email: `profile-${Date.now()}@example.com`,
      password: "PassWord1",
    },
    withCookie: false,
  });
  assert.equal(signUp.status, 200, JSON.stringify(await json(signUp.clone())));
  const setCookie = signUp.headers.getSetCookie?.() ?? [];
  cookie = setCookie.map((value) => value.split(";")[0]).join("; ");
  assert.ok(cookie);
});

test("PATCH /api/me updates name, phone, address, and profile image", async () => {
  const updates = {
    name: "Updated Name",
    phone: "+880 1712-345678",
    address: "Dhanmondi, Dhaka",
    profileImage: "https://i.ibb.co/example-avatar.png",
  };

  const res = await request("/api/me", { method: "PATCH", body: updates });
  assert.equal(res.status, 200, JSON.stringify(await json(res.clone())));
  const body = await json(res);
  for (const [key, value] of Object.entries(updates)) {
    assert.equal(body.user[key], value);
  }
  assert.equal(body.user.password, undefined);

  const getRes = await request("/api/me");
  assert.equal(getRes.status, 200);
  const getBody = await json(getRes);
  for (const [key, value] of Object.entries(updates)) {
    assert.equal(getBody.user[key], value);
  }
});

test("PATCH /api/me validates input and blocks role escalation", async () => {
  const empty = await request("/api/me", { method: "PATCH", body: {} });
  assert.equal(empty.status, 400);

  const shortName = await request("/api/me", { method: "PATCH", body: { name: "A" } });
  assert.equal(shortName.status, 400);

  for (const profileImage of ["javascript:alert(1)", "http://example.com/a.png", "data:image/png;base64,AA"]) {
    const res = await request("/api/me", { method: "PATCH", body: { profileImage } });
    assert.equal(res.status, 400, profileImage);
  }

  const escalation = await request("/api/me", {
    method: "PATCH",
    body: { name: "Still Buyer", role: "admin", isBanned: false },
  });
  assert.equal(escalation.status, 200);
  const me = await json(await request("/api/me"));
  assert.equal(me.user.role, "buyer");
  assert.equal(me.user.name, "Still Buyer");
});

test("POST /api/me/image requires authentication and validates image payload", async () => {
  const noAuth = await request("/api/me/image", {
    method: "POST",
    body: { image: "not-base64" },
    withCookie: false,
  });
  assert.equal(noAuth.status, 401);

  const bad = await request("/api/me/image", {
    method: "POST",
    body: { image: "%%%not-base64%%%" },
  });
  assert.equal(bad.status, 400);
});

test("PATCH /api/seller/profile is seller-only and updates business + contact fields", async () => {
  const noAuth = await request("/api/seller/profile", {
    method: "PATCH",
    body: { businessName: "Anonymous Shop" },
    withCookie: false,
  });
  assert.equal(noAuth.status, 401);

  const buyerDenied = await request("/api/seller/profile", {
    method: "PATCH",
    body: { businessName: "Buyer Shop" },
  });
  assert.equal(buyerDenied.status, 403);

  const signUp = await request("/api/auth/sign-up/email", {
    method: "POST",
    body: {
      name: "Seller Owner",
      email: `seller-profile-${Date.now()}@example.com`,
      password: "PassWord1",
      accountType: "sell",
      businessName: "Initial Shop",
      businessDescription: "Initial shop description for testing",
      nidOrDocument: "NID-123456",
    },
    withCookie: false,
  });
  assert.equal(signUp.status, 200, JSON.stringify(await json(signUp.clone())));
  const setCookie = signUp.headers.getSetCookie?.() ?? [];
  const sellerCookie = setCookie.map((value) => value.split(";")[0]).join("; ");
  assert.ok(sellerCookie);

  const originalCookie = cookie;
  cookie = sellerCookie;
  try {
    const updates = {
      businessName: "Updated Shop",
      businessDescription: "A community shop for pre-loved treasures and finds.",
      phone: "+880 1711-998877",
      address: "Gulshan, Dhaka",
      profileImage: "https://i.ibb.co/seller-avatar.png",
    };
    const res = await request("/api/seller/profile", { method: "PATCH", body: updates });
    assert.equal(res.status, 200, JSON.stringify(await json(res.clone())));
    const body = await json(res);
    for (const [key, value] of Object.entries(updates)) {
      assert.equal(body.user[key], value);
    }
    assert.equal(body.user.password, undefined);

    const me = await json(await request("/api/me"));
    for (const [key, value] of Object.entries(updates)) {
      assert.equal(me.user[key], value);
    }

    const partial = await request("/api/seller/profile", {
      method: "PATCH",
      body: { phone: "+880 1811-223344" },
    });
    assert.equal(partial.status, 200);
    const partialBody = await json(partial);
    assert.equal(partialBody.user.phone, "+880 1811-223344");
    assert.equal(partialBody.user.businessName, updates.businessName);
    assert.equal(partialBody.user.businessDescription, updates.businessDescription);

    const cleared = await request("/api/seller/profile", {
      method: "PATCH",
      body: { businessDescription: "" },
    });
    assert.equal(cleared.status, 200);
    assert.equal((await json(cleared)).user.businessDescription, "");

    const invalid = await request("/api/seller/profile", {
      method: "PATCH",
      body: { businessName: "A", businessDescription: "short" },
    });
    assert.equal(invalid.status, 400);
  } finally {
    cookie = originalCookie;
  }
});
