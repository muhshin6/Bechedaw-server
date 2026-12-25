import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { afterEach, test } from "node:test";
import { env } from "../src/config/env.js";
import { errorHandler } from "../src/middlewares/error.middleware.js";
import { uploadListingImage } from "../src/services/image.service.js";
import {
  createCategorySchema,
  createListingSchema,
  updateListingSchema,
} from "../src/utils/schemas.js";

/**
 * Regression coverage for ImgBB upload service. In commit 1441b69 the service
 * read `env.IMGBB_API_KEY` (undefined) instead of `env.imgbbApiKey`, sending
 * `key=undefined` to ImgBB. Tests stub fetch so no real upload occurs and no
 * secret value is logged or asserted directly.
 */
// Minimal valid 1x1 transparent PNG.
const PNG_BASE64 = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489" +
    "0000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex"
).toString("base64");

const GENERIC_UPLOAD_ERROR = "Image upload failed. Please try again later.";
const GENERIC_CONFIG_ERROR = "Image uploads are temporarily unavailable.";
const PRIVATE_UPSTREAM_DETAIL = "IMG_BB_PRIVATE_DETAIL_42";

const originalFetch = globalThis.fetch;
const originalConsoleError = console.error;
let calls = [];
let respond = null;
let errorLogs = [];

const stubFetch = (handler) => {
  calls = [];
  respond = handler;
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    return respond(url, options);
  };
};

const captureErrorLogs = () => {
  errorLogs = [];
  console.error = (...args) => {
    errorLogs.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "));
  };
};

const okResponse = (body) => ({
  ok: true,
  json: async () => body,
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  console.error = originalConsoleError;
  calls = [];
  respond = null;
  errorLogs = [];
});

const expectHttpError = async (promise, status) => {
  await assert.rejects(promise, (error) => {
    assert.equal(error.status, status);
    assert.equal(error.name, "HttpError");
    return true;
  });
};

test("sends the configured imgbbApiKey (not undefined) and returns the display URL", async () => {
  stubFetch(() =>
    okResponse({
      success: true,
      data: {
        url: "https://ibb.co/example",
        display_url: "https://i.ibb.co/example.png",
      },
    })
  );

  const result = await uploadListingImage({ image: PNG_BASE64, name: "photo.png" });

  assert.equal(result.url, "https://i.ibb.co/example.png");
  assert.equal(calls.length, 1);

  const endpoint = new URL(calls[0].url);
  assert.equal(`${endpoint.origin}${endpoint.pathname}`, "https://api.imgbb.com/1/upload");
  assert.equal(endpoint.searchParams.get("key"), env.imgbbApiKey);
  assert.notEqual(endpoint.searchParams.get("key"), "undefined");
  assert.equal(calls[0].options.method, "POST");
  assert.ok(calls[0].options.body instanceof FormData);
  assert.equal(calls[0].options.body.get("name"), "photo.png");
  assert.equal(calls[0].options.body.get("image"), PNG_BASE64);
});

test("returns 503 when IMGBB_API_KEY is not configured and does not call ImgBB", () => {
  // Run in a child process with no .env key loaded (env.js is frozen at import).
  const script = `
    import { uploadListingImage } from "./src/services/image.service.js";
    globalThis.fetch = () => { throw new Error("fetch must not be called"); };
    try {
      await uploadListingImage({ image: process.env.TEST_PNG });
      process.stdout.write("NO_ERROR");
    } catch (error) {
      process.stdout.write(JSON.stringify({ status: error.status, message: error.message }));
    }
  `;

  const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: {
      ...process.env,
      DOTENV_CONFIG_PATH: "nonexistent-image-upload-test.env",
      IMGBB_API_KEY: "",
      IMAGEBB_API_KEY: "",
      MONGODB_URI: "mongodb://127.0.0.1:27017/image_upload_test",
      BETTER_AUTH_SECRET: "test-only-secret-at-least-32-characters-long",
      BETTER_AUTH_URL: "http://localhost:5000",
      TEST_PNG: PNG_BASE64,
    },
  });

  assert.equal(child.status, 0, child.stderr);
  const result = JSON.parse(child.stdout.trim());
  assert.equal(result.status, 503);
  assert.equal(result.message, GENERIC_CONFIG_ERROR);
  assert.ok(!/\.env|IMGBB_API_KEY|IMAGEBB/i.test(result.message));
});

test("rejects empty payloads, non-base64 strings and images over 5 MB", async () => {
  stubFetch(() => okResponse({ success: true, data: { url: "https://i.ibb.co/x" } }));

  await expectHttpError(uploadListingImage({ image: "" }), 400);
  await expectHttpError(uploadListingImage({ image: "%%%not-base64%%%" }), 400);

  const oversized = Buffer.alloc(5 * 1024 * 1024 + 1, 0).toString("base64");
  await expectHttpError(uploadListingImage({ image: oversized }), 400);
  assert.equal(calls.length, 0);
});

test("rejects bytes that are not JPEG, PNG, GIF or WebP by magic bytes", async () => {
  stubFetch(() => okResponse({ success: true, data: { url: "https://i.ibb.co/x" } }));

  const textFile = Buffer.from("this is plain text, not an image").toString("base64");
  await expectHttpError(uploadListingImage({ image: textFile }), 400);
  assert.equal(calls.length, 0);
});

test("returns a generic 502 and logs redacted details when ImgBB rejects the upload", async () => {
  captureErrorLogs();
  stubFetch(() => ({
    ok: false,
    status: 400,
    json: async () => ({
      success: false,
      error: { message: `Invalid API key: ${PRIVATE_UPSTREAM_DETAIL}`, code: 100 },
    }),
  }));

  await assert.rejects(uploadListingImage({ image: PNG_BASE64 }), (error) => {
    assert.equal(error.status, 502);
    assert.equal(error.name, "HttpError");
    assert.equal(error.message, GENERIC_UPLOAD_ERROR);
    assert.ok(!error.message.includes(PRIVATE_UPSTREAM_DETAIL));
    assert.ok(!/api key|imgbb/i.test(error.message));
    return true;
  });

  assert.equal(calls.length, 1);
  assert.ok(errorLogs.length > 0, "upstream details should be logged server-side");
  assert.ok(errorLogs.join("\n").includes(PRIVATE_UPSTREAM_DETAIL));
});

test("returns a generic 502 and logs redacted details when ImgBB cannot be reached", async () => {
  captureErrorLogs();
  stubFetch(() => {
    throw new Error(`connect ECONNREFUSED https://api.imgbb.com/1/upload?key=${PRIVATE_UPSTREAM_DETAIL}`);
  });

  await assert.rejects(uploadListingImage({ image: PNG_BASE64 }), (error) => {
    assert.equal(error.status, 502);
    assert.equal(error.message, GENERIC_UPLOAD_ERROR);
    assert.ok(!error.message.includes(PRIVATE_UPSTREAM_DETAIL));
    return true;
  });

  assert.equal(calls.length, 1);
  assert.ok(errorLogs.length > 0);
});

test("redacts the configured API key from server logs when upstream echoes it", () => {
  const fakeKey = "imgbb_secret_sentinel_98765";
  const script = `
    import { uploadListingImage } from "./src/services/image.service.js";
    let logText = "";
    console.error = (...args) => {
      logText += args.map((arg) => typeof arg === "string" ? arg : JSON.stringify(arg)).join(" ");
    };
    globalThis.fetch = async () => ({
      ok: false,
      status: 400,
      json: async () => ({
        success: false,
        error: { message: process.env.UPSTREAM_ERROR, code: 100 },
      }),
    });
    try {
      await uploadListingImage({ image: process.env.TEST_PNG });
      process.stdout.write(JSON.stringify({ unexpected: true }));
    } catch (error) {
      process.stdout.write(JSON.stringify({
        status: error.status,
        clientMessage: error.message,
        detailLogged: logText.includes("IMG_BB_PRIVATE_DETAIL"),
        keyLeakedToClient: error.message.includes(process.env.FAKE_IMGBB_KEY),
        keyLeakedToLogs: logText.includes(process.env.FAKE_IMGBB_KEY),
        redactedInLogs: logText.includes("[REDACTED]"),
      }));
    }
  `;

  const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: {
      ...process.env,
      DOTENV_CONFIG_PATH: "nonexistent-image-upload-test.env",
      IMGBB_API_KEY: fakeKey,
      IMAGEBB_API_KEY: "",
      MONGODB_URI: "mongodb://127.0.0.1:27017/image_upload_test",
      BETTER_AUTH_SECRET: "test-only-secret-at-least-32-characters-long",
      BETTER_AUTH_URL: "http://localhost:5000",
      TEST_PNG: PNG_BASE64,
      UPSTREAM_ERROR: `Invalid API key: ${fakeKey} (IMG_BB_PRIVATE_DETAIL)`,
    },
  });

  assert.equal(child.status, 0, child.stderr);
  const result = JSON.parse(child.stdout.trim());
  assert.equal(result.status, 502);
  assert.equal(result.clientMessage, GENERIC_UPLOAD_ERROR);
  assert.equal(result.detailLogged, true);
  assert.equal(result.keyLeakedToClient, false);
  assert.equal(result.keyLeakedToLogs, false);
  assert.equal(result.redactedInLogs, true);
});

test("error middleware returns only the generic ImgBB error body", async () => {
  captureErrorLogs();
  stubFetch(() => ({
    ok: false,
    status: 400,
    json: async () => ({
      success: false,
      error: { message: `Invalid API key: ${env.imgbbApiKey} (${PRIVATE_UPSTREAM_DETAIL})` },
    }),
  }));

  let thrown;
  try {
    await uploadListingImage({ image: PNG_BASE64 });
  } catch (error) {
    thrown = error;
  }
  assert.ok(thrown, "expected an HttpError");

  let status = null;
  let body = null;
  errorHandler(thrown, null, {
    status(value) {
      status = value;
      return this;
    },
    json(value) {
      body = value;
      return this;
    },
  });

  assert.equal(status, 502);
  assert.deepEqual(body, { error: GENERIC_UPLOAD_ERROR });
  assert.ok(!JSON.stringify(body).includes(env.imgbbApiKey));
  assert.ok(!JSON.stringify(body).includes(PRIVATE_UPSTREAM_DETAIL));
  assert.ok(errorLogs.join("\n").includes("[REDACTED]"));
});

test("redacts URL-encoded and JSON-encoded API key variants in server logs", () => {
  const fakeKey = "abc+def/ghi==";
  const encodedKey = encodeURIComponent(fakeKey);
  const script = `
    import { uploadListingImage } from "./src/services/image.service.js";
    import { errorHandler } from "./src/middlewares/error.middleware.js";
    let logText = "";
    console.error = (...args) => {
      logText += args.map((arg) => typeof arg === "string" ? arg : JSON.stringify(arg)).join(" ");
    };
    globalThis.fetch = async () => ({
      ok: false,
      status: 400,
      json: async () => ({ success: false, error: { message: process.env.UPSTREAM_ERROR } }),
    });
    let thrown;
    try {
      await uploadListingImage({ image: process.env.TEST_PNG });
    } catch (error) {
      thrown = error;
    }
    let clientBody = null;
    errorHandler(thrown, null, { status() { return this; }, json(body) { clientBody = body; } });
    process.stdout.write(JSON.stringify({
      status: thrown.status,
      clientBody,
      rawKeyLeaked: logText.includes(process.env.FAKE_IMGBB_KEY),
      encodedKeyLeaked: logText.includes(process.env.ENCODED_KEY),
      keyParamLeaked: logText.includes("key%3D" + process.env.ENCODED_KEY),
      detailLogged: logText.includes("IMG_BB_PRIVATE_DETAIL"),
      redactedInLogs: logText.includes("[REDACTED]"),
    }));
  `;

  const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: {
      ...process.env,
      DOTENV_CONFIG_PATH: "nonexistent-image-upload-test.env",
      IMGBB_API_KEY: fakeKey,
      IMAGEBB_API_KEY: "",
      MONGODB_URI: "mongodb://127.0.0.1:27017/image_upload_test",
      BETTER_AUTH_SECRET: "test-only-secret-at-least-32-characters-long",
      BETTER_AUTH_URL: "http://localhost:5000",
      TEST_PNG: PNG_BASE64,
      ENCODED_KEY: encodedKey,
      UPSTREAM_ERROR:
        `IMG_BB_PRIVATE_DETAIL key%3D${encodedKey} bare=${encodedKey} ` +
        `https%3A%2F%2Fapi.imgbb.com%2F1%2Fupload%3Fkey%3D${encodedKey} ` +
        `json={"key":"${fakeKey}"} Bearer ${fakeKey}`,
    },
  });

  assert.equal(child.status, 0, child.stderr);
  const result = JSON.parse(child.stdout.trim());
  assert.equal(result.status, 502);
  assert.deepEqual(result.clientBody, { error: GENERIC_UPLOAD_ERROR });
  assert.equal(result.rawKeyLeaked, false);
  assert.equal(result.encodedKeyLeaked, false);
  assert.equal(result.keyParamLeaked, false);
  assert.equal(result.detailLogged, true);
  assert.equal(result.redactedInLogs, true);
});

test("rejects non-HTTPS or malformed image URLs returned by ImgBB", async () => {
  const unsafeUrls = [
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "http://i.ibb.co/x.png",
    "ftp://i.ibb.co/x.png",
    "not-a-url",
    "https://user:pass@i.ibb.co/x.png",
  ];

  for (const bad of unsafeUrls) {
    captureErrorLogs();
    stubFetch(() => okResponse({ success: true, data: { url: bad, display_url: bad } }));
    await expectHttpError(uploadListingImage({ image: PNG_BASE64 }), 502);
    assert.ok(errorLogs.join("\n").includes("unsafe_image_url"), `expected rejection log for ${bad}`);
    assert.ok(!errorLogs.join("\n").includes(env.imgbbApiKey));
  }

  stubFetch(() => okResponse({ success: true, data: { url: "https://i.ibb.co/fallback.png" } }));
  assert.equal((await uploadListingImage({ image: PNG_BASE64 })).url, "https://i.ibb.co/fallback.png");
});

test("listing and category image URL schemas reject unsafe protocols and accept HTTPS", () => {
  const listingBase = {
    title: "Valid listing",
    price: 20,
    categoryId: "507f1f77bcf86cd799439011",
    condition: "used",
    images: [],
    description: "",
    location: "",
  };

  for (const bad of [
    "javascript:alert(1)",
    "data:image/png;base64,AAA",
    "http://example.com/a.jpg",
    "file:///etc/passwd",
    "https://user:pass@example.com/a.jpg",
    "//example.com/a.jpg",
  ]) {
    assert.equal(createListingSchema.safeParse({ ...listingBase, images: [bad] }).success, false, bad);
    assert.equal(updateListingSchema.safeParse({ images: [bad] }).success, false, bad);
    assert.equal(createCategorySchema.safeParse({ name: "Valid", image: bad }).success, false, bad);
  }

  for (const good of [
    "https://i.ibb.co/photo.png",
    "https://i.ibb.co/photo.png?width=600&format=webp",
    "https://example.com:8443/a.jpg",
  ]) {
    assert.equal(createListingSchema.safeParse({ ...listingBase, images: [good] }).success, true, good);
    assert.equal(updateListingSchema.safeParse({ images: [good] }).success, true, good);
    assert.equal(createCategorySchema.safeParse({ name: "Valid", image: good }).success, true, good);
  }
  assert.equal(createCategorySchema.safeParse({ name: "Valid", image: "" }).success, true);
});
