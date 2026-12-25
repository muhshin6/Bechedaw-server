import { env } from "../config/env.js";
import { HttpError } from "../utils/http-error.js";

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const GENERIC_UPLOAD_ERROR = "Image upload failed. Please try again later.";
const GENERIC_CONFIG_ERROR = "Image uploads are temporarily unavailable.";

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const isSecureImageUrl = (value) => {
  if (typeof value !== "string" || !value.trim()) return false;
  try {
    const parsed = new URL(value);
    return (
      parsed.protocol === "https:" &&
      Boolean(parsed.hostname) &&
      !parsed.username &&
      !parsed.password
    );
  } catch {
    return false;
  }
};

/** Redacts raw, URL-encoded and common secret patterns before server-side logging. */
const redactSecrets = (value) => {
  let text = typeof value === "string" ? value : "";
  if (!text) return "";

  if (env.imgbbApiKey) {
    const key = env.imgbbApiKey;
    const encoded = encodeURIComponent(key);
    for (const secret of [key, key.replace(/\+/g, " "), encoded, encodeURIComponent(encoded)]) {
      if (!secret) continue;
      text = text.replace(new RegExp(escapeRegex(secret), "gi"), "[REDACTED]");
    }
  }

  return text
    .replace(/([?&]key=)[^&\s"']+/gi, "$1[REDACTED]")
    .replace(/((?:[?&]|%3f|%26)key(?:%3d|%253d))[^&\s"']+/gi, "$1[REDACTED]")
    .replace(/("key"\s*:\s*")[^"]+/gi, "$1[REDACTED]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
    .replace(/\b(sk_live|sk_test|whsec|AIza)[A-Za-z0-9._-]+/g, "$1[REDACTED]")
    .slice(0, 300);
};

const logUpstreamFailure = (event, details) => {
  const safeDetails = {};
  for (const [key, value] of Object.entries(details)) {
    if (value === undefined) continue;
    safeDetails[key] = typeof value === "string" ? redactSecrets(value) : value;
  }
  console.error(`[image-upload] ${event}`, safeDetails);
};

const imageTypeOf = (buffer) => {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "image/jpeg";
  }
  if (buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    return "image/png";
  }
  if (buffer.subarray(0, 6).toString("ascii").match(/^GIF8[79]a$/)) {
    return "image/gif";
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
};

export const uploadListingImage = async ({ image, name }) => {
  if (!env.imgbbApiKey) {
    throw new HttpError(503, GENERIC_CONFIG_ERROR);
  }

  const buffer = Buffer.from(image, "base64");
  if (!buffer.length || buffer.length > MAX_IMAGE_BYTES) {
    throw new HttpError(400, "Image must be smaller than 5 MB.");
  }
  if (!imageTypeOf(buffer)) {
    throw new HttpError(400, "Upload a JPEG, PNG, GIF, or WebP image.");
  }

  const form = new FormData();
  form.set("image", image);
  if (name) form.set("name", name);

  const endpoint = new URL("https://api.imgbb.com/1/upload");
  endpoint.searchParams.set("key", env.imgbbApiKey);

  let response;
  try {
    response = await fetch(endpoint, { method: "POST", body: form });
  } catch (error) {
    logUpstreamFailure("network_error", {
      message: error?.message || "Unknown network error",
    });
    throw new HttpError(502, GENERIC_UPLOAD_ERROR);
  }

  let result;
  let parseFailed = false;
  try {
    result = await response.json();
  } catch {
    parseFailed = true;
    result = null;
  }

  if (!response.ok || !result?.success || !result?.data?.url) {
    logUpstreamFailure("upstream_rejection", {
      status: response.status,
      parseFailed,
      message: result?.error?.message || "No error details returned",
      code: result?.error?.code,
    });
    throw new HttpError(502, GENERIC_UPLOAD_ERROR);
  }

  const url = result.data.display_url || result.data.url;
  if (!isSecureImageUrl(url)) {
    logUpstreamFailure("unsafe_image_url", {
      status: response.status,
      parseFailed,
      message: "ImgBB returned a missing or non-HTTPS image URL",
    });
    throw new HttpError(502, GENERIC_UPLOAD_ERROR);
  }

  return { url };
};
