import test from "node:test";
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";

process.env.MONGODB_URI ||= "mongodb://127.0.0.1:27017/oauth_social_test";
process.env.BETTER_AUTH_SECRET ||= "test-only-secret-at-least-32-characters-long";
process.env.BETTER_AUTH_URL ||= "http://localhost:5000";
process.env.CLIENT_URL ||= "http://localhost:3000";
process.env.GOOGLE_CLIENT_ID ||= "test-google-client";
process.env.GOOGLE_CLIENT_SECRET ||= "test-google-secret";
process.env.GITHUB_CLIENT_ID ||= "test-github-client";
process.env.GITHUB_CLIENT_SECRET ||= "test-github-secret";

let mongod;
let db;
let auth;
let server;
let base;

test.before(async () => {
  mongod = await MongoMemoryServer.create({ instance: { dbName: "oauth_social_test" } });
  process.env.MONGODB_URI = mongod.getUri("oauth_social_test");

  db = await import("../src/config/db.js");
  const authConfig = await import("../src/config/betterAuth.js");
  const appModule = await import("../src/app.js");

  await db.connectDB();
  auth = authConfig.createAuth(db.getDb());
  const app = appModule.createApp(auth);
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
  await Promise.race([
    mongod.stop(),
    new Promise((resolve) => setTimeout(resolve, 5000)),
  ]);
  process.exit(0);
});

async function getSocialRedirect(provider) {
  const response = await fetch(`${base}/api/auth/sign-in/social`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost:3000" },
    body: JSON.stringify({ provider, callbackURL: "http://localhost:3000/dashboard" }),
    redirect: "manual",
  });

  assert.equal(response.status, 200);
  const body = await response.json();
  return new URL(body.url);
}

test("GitHub sign-in redirects to GitHub with the app callback URL", async () => {
  const url = await getSocialRedirect("github");

  assert.equal(url.host, "github.com");
  assert.equal(url.pathname, "/login/oauth/authorize");
  assert.equal(url.searchParams.get("redirect_uri"), "http://localhost:5000/api/auth/callback/github");
  assert.match(url.searchParams.get("scope"), /read:user/);
});

test("Google sign-in redirects to Google with the app callback URL", async () => {
  const url = await getSocialRedirect("google");

  assert.equal(url.host, "accounts.google.com");
  assert.equal(url.searchParams.get("redirect_uri"), "http://localhost:5000/api/auth/callback/google");
});