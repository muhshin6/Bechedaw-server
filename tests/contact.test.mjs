import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { MongoMemoryServer } from "mongodb-memory-server";
import { createRateLimiter } from "../src/middlewares/rate-limit.middleware.js";

process.env.MONGODB_URI ||= "mongodb://127.0.0.1:27017/contact_test";
process.env.BETTER_AUTH_SECRET ||= "test-only-secret-at-least-32-characters-long";
process.env.BETTER_AUTH_URL ||= "http://localhost:5000";
process.env.CLIENT_URL ||= "http://localhost:3000";

let mongod, db, appModule, auth;
let server, base;

const sent = [];

const fakeTransporter = {
  sendMail: async (options) => {
    sent.push(options);
    return { messageId: `msg-${sent.length}` };
  },
};

const failingTransporter = {
  sendMail: async () => {
    throw new Error("SMTP connection refused");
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

const request = (path, body, method = "POST") =>
  fetch(`${base}${path}`, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json", origin: "http://localhost:3000" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const validMessage = {
  name: "Rahim Uddin",
  email: "rahim@example.com",
  message: "I have a question about my recent order on Bechedaw.",
};

// Every test app except the dedicated rate-limit test gets a generous
// limiter so the shared default quota (5 / 15 min) never interferes.
const generousLimiter = () =>
  createRateLimiter({
    windowMs: 60_000,
    max: 1000,
    message: "Too many messages from this address. Please wait a while and try again.",
  });

before(async () => {
  mongod = await MongoMemoryServer.create({ instance: { dbName: "contact_test" } });
  process.env.MONGODB_URI = mongod.getUri();
  db = await import("../src/config/db.js");
  const authModule = await import("../src/config/betterAuth.js");
  appModule = await import("../src/app.js");

  await db.connectDB();
  auth = authModule.createAuth(db.getDb());

  const { createContactService } = await import("../src/services/contact.service.js");
  const contact = createContactService({
    transporter: fakeTransporter,
    to: "inbox@example.com",
    from: "no-reply@example.com",
  });
  const app = appModule.createApp(auth, null, { contact, contactLimiter: generousLimiter() });
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (db) await db.disconnectDB();
  if (mongod) await mongod.stop();
});

test("POST /api/contact is public and validates input", async () => {
  const invalidBodies = [
    {},
    { name: "R", email: "rahim@example.com", message: validMessage.message },
    { name: "Rahim Uddin", email: "not-an-email", message: validMessage.message },
    { name: "Rahim Uddin", email: "rahim@example.com", message: "short" },
    { name: "x".repeat(81), email: "rahim@example.com", message: validMessage.message },
    { name: 123, email: "rahim@example.com", message: validMessage.message },
    { name: "Rahim Uddin", email: "rahim@example.com", message: "x".repeat(5001) },
  ];

  const beforeCount = sent.length;
  for (const body of invalidBodies) {
    const res = await request("/api/contact", body);
    assert.equal(res.status, 400, JSON.stringify(body));
    const data = await json(res);
    assert.equal(data.error, "Validation failed");
    assert.ok(Array.isArray(data.issues));
  }
  assert.equal(sent.length, beforeCount, "invalid payloads must not send email");
});

test("POST /api/contact sends the message and returns success", async () => {
  const res = await request("/api/contact", validMessage);
  assert.equal(res.status, 200);
  const data = await json(res);
  assert.equal(data.success, true);
  assert.equal(data.delivered, true);
  assert.equal(data.to, "inbox@example.com");
  assert.match(data.message, /sent/i);

  assert.equal(sent.length, 1);
  const mail = sent[0];
  assert.equal(mail.to, "inbox@example.com");
  assert.equal(mail.from, "no-reply@example.com");
  assert.equal(mail.replyTo.address, "rahim@example.com");
  assert.equal(mail.replyTo.name, "Rahim Uddin");
  assert.equal(mail.subject, "New contact message from Rahim Uddin");
  assert.ok(mail.text.includes(validMessage.message));
  assert.ok(mail.html.includes("Rahim Uddin"));
});

test("POST /api/contact escapes HTML in the email body", async () => {
  const res = await request("/api/contact", {
    name: "<script>alert('x')</script> Hacker",
    email: "hacker@example.com",
    message: "<img src=x onerror=alert(1)> please approve my listing",
  });
  assert.equal(res.status, 200);

  const mail = sent[sent.length - 1];
  assert.ok(!mail.html.includes("<script>"));
  assert.ok(!mail.html.includes("<img"));
  assert.ok(mail.html.includes("&lt;script&gt;"));
  assert.ok(mail.text.includes("<script>"), "plain-text body keeps the original wording");
});

test("POST /api/contact surfaces SMTP failures as a safe 502", async () => {
  const { createContactService } = await import("../src/services/contact.service.js");
  const broken = createContactService({
    transporter: failingTransporter,
    to: "inbox@example.com",
    from: "no-reply@example.com",
    log: { info() {}, error() {} },
  });
  const app = appModule.createApp(auth, null, { contact: broken, contactLimiter: generousLimiter() });
  const brokenServer = app.listen(0);
  await new Promise((resolve) => brokenServer.once("listening", resolve));
  const brokenBase = `http://127.0.0.1:${brokenServer.address().port}`;

  try {
    const res = await fetch(`${brokenBase}/api/contact`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(validMessage),
    });
    assert.equal(res.status, 502);
    const data = await json(res);
    assert.equal(
      data.error,
      "Your message could not be sent right now. Please try again later."
    );
    assert.ok(!data.error.includes("SMTP connection refused"));
  } finally {
    await new Promise((resolve) => brokenServer.close(resolve));
  }
});

test("POST /api/contact returns 503 when SMTP is not configured", async () => {
  const { createContactService } = await import("../src/services/contact.service.js");
  const unconfigured = createContactService({ configured: false });
  const app = appModule.createApp(auth, null, { contact: unconfigured, contactLimiter: generousLimiter() });
  const emptyServer = app.listen(0);
  await new Promise((resolve) => emptyServer.once("listening", resolve));
  const emptyBase = `http://127.0.0.1:${emptyServer.address().port}`;

  try {
    const res = await fetch(`${emptyBase}/api/contact`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(validMessage),
    });
    assert.equal(res.status, 503);
    const data = await json(res);
    assert.match(data.error, /not configured/);
  } finally {
    await new Promise((resolve) => emptyServer.close(resolve));
  }
});

test("contact route is rate limited per IP without affecting other routes", async () => {
  let clock = Date.now();
  const { createContactService } = await import("../src/services/contact.service.js");
  const contact = createContactService({
    transporter: fakeTransporter,
    to: "inbox@example.com",
    from: "no-reply@example.com",
  });
  const limiter = createRateLimiter({
    windowMs: 60_000,
    max: 2,
    now: () => clock,
    message: "Too many messages from this address. Please wait a while and try again.",
  });
  const app = appModule.createApp(auth, null, { contact, contactLimiter: limiter });
  const limitedServer = app.listen(0);
  await new Promise((resolve) => limitedServer.once("listening", resolve));
  const limitedBase = `http://127.0.0.1:${limitedServer.address().port}`;

  const call = async (path, body, forwardedFor) => {
    const res = await fetch(`${limitedBase}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        "x-forwarded-for": forwardedFor,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, retryAfter: res.headers.get("retry-after"), data: await json(res) };
  };

  try {
    const startCount = sent.length;
    const first = await call("/api/contact", validMessage, "10.0.0.1");
    const second = await call("/api/contact", validMessage, "10.0.0.1");
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal(sent.length, startCount + 2);

    const blocked = await call("/api/contact", validMessage, "10.0.0.1");
    assert.equal(blocked.status, 429);
    assert.ok(blocked.retryAfter);
    assert.equal(sent.length, startCount + 2, "blocked requests must not send email");

    for (let index = 0; index < 3; index += 1) {
      assert.equal((await call("/api/health", undefined, "10.0.0.1")).status, 200);
    }

    assert.equal(
      (await call("/api/contact", validMessage, "10.0.0.2")).status,
      200,
      "different IP has an independent quota"
    );

    clock += 60_001;
    assert.equal(
      (await call("/api/contact", validMessage, "10.0.0.1")).status,
      200,
      "quota resets after the window"
    );
  } finally {
    await new Promise((resolve) => limitedServer.close(resolve));
  }
});
