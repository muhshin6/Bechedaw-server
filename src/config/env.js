import "dotenv/config";

const required = ["MONGODB_URI", "BETTER_AUTH_SECRET", "BETTER_AUTH_URL"];

for (const key of required) {
  if (!process.env[key]) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
}

if (process.env.MONGODB_URI?.includes("${")) {
  throw new Error(
    "MONGODB_URI contains an unsubstituted ${VAR} placeholder. dotenv does not " +
      "expand variables inside values; insert the real value and URL-encode " +
      "special characters in the username/password."
  );
}

const parsedPort = Number(process.env.PORT);
const positiveInt = (value, fallback) => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

export const env = Object.freeze({
  port: Number.isInteger(parsedPort) && parsedPort > 0 ? parsedPort : 5000,
  nodeEnv: process.env.NODE_ENV || "development",
  mongoUri: process.env.MONGODB_URI,
  corsOrigin: (process.env.CORS_ORIGIN || "http://localhost:3000")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
  clientUrl: process.env.CLIENT_URL || "http://localhost:3000",
  betterAuthSecret: process.env.BETTER_AUTH_SECRET,
  betterAuthUrl: process.env.BETTER_AUTH_URL,
  stripeSecretKey: process.env.STRIPE_SECRET_KEY || "",
  stripeWebhookSecret: process.env.STRIPE_WEBHOOK_SECRET || "",
  stripeCurrency: (process.env.STRIPE_CURRENCY || "usd").toLowerCase(),
  imgbbApiKey: process.env.IMGBB_API_KEY || process.env.IMAGEBB_API_KEY || "",
  geminiApiKey: process.env.GEMINI_API_KEY || "",
  geminiModel: process.env.GEMINI_MODEL || "gemini-2.5-flash",
  googleClientId: process.env.GOOGLE_CLIENT_ID || "",
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET || "",
  githubClientId: process.env.GITHUB_CLIENT_ID || "",
  githubClientSecret: process.env.GITHUB_CLIENT_SECRET || "",
  assistantRateLimitMax: positiveInt(process.env.ASSISTANT_RATE_LIMIT_MAX, 20),
  assistantRateLimitWindowMs: positiveInt(process.env.ASSISTANT_RATE_LIMIT_WINDOW_MS, 60_000),
  smtpHost: process.env.SMTP_HOST || "",
  smtpPort: positiveInt(process.env.SMTP_PORT, 587),
  smtpSecure: process.env.SMTP_SECURE
    ? process.env.SMTP_SECURE === "true"
    : Number(process.env.SMTP_PORT) === 465,
  smtpUser: process.env.SMTP_USER || "",
  smtpPass: process.env.SMTP_PASS || "",
  contactToEmail: process.env.CONTACT_TO_EMAIL || "contact@bechedaw.com",
  contactFrom: process.env.CONTACT_FROM || "",
  contactRateLimitMax: positiveInt(process.env.CONTACT_RATE_LIMIT_MAX, 5),
  contactRateLimitWindowMs: positiveInt(process.env.CONTACT_RATE_LIMIT_WINDOW_MS, 900_000),
});
