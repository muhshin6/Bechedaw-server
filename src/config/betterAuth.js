import { ObjectId } from "mongodb";
import { APIError, betterAuth } from "better-auth";
import { mongodbAdapter } from "better-auth/adapters/mongodb";
import { hashPassword } from "better-auth/crypto";
import { jwt } from "better-auth/plugins/jwt";
import { env } from "./env.js";
import { createSellerApplicationSchema } from "../utils/schemas.js";
import { createRegistrationApplication } from "../services/buyer.service.js";

const hasUpperAndLower = (password) =>
  /[A-Z]/.test(password) && /[a-z]/.test(password);

/**
 * BetterAuth owns authentication and stores accounts/sessions/JWKS itself.
 * The application User model reads the same `users` collection via Mongoose,
 * so there is only one user store.
 */
export const createAuth = (db) =>
  betterAuth({
    secret: env.betterAuthSecret,
    baseURL: env.betterAuthUrl,
    database: mongodbAdapter(db),
    trustedOrigins: env.corsOrigin,

    advanced: {
      database: {
        // BetterAuth stores these string IDs as `_id` in MongoDB.
        generateId: () => new ObjectId().toString(),
      },
      defaultCookieAttributes: {
        sameSite: "none",
        secure: true,
        httpOnly: true,
      },
    },

    emailAndPassword: {
      enabled: true,
      minPasswordLength: 6,
      password: {
        hash: async (password) => {
          if (!hasUpperAndLower(password)) {
            throw new APIError("BAD_REQUEST", {
              message:
                "Password must contain at least one uppercase and one lowercase letter",
            });
          }
          return hashPassword(password);
        },
      },
    },

    socialProviders: {
      google: {
        clientId: env.googleClientId,
        clientSecret: env.googleClientSecret,
      },
      github: {
        clientId: env.githubClientId,
        clientSecret: env.githubClientSecret,
      },
    },

    plugins: [jwt()],

    user: {
      modelName: "users",
      fields: { image: "profileImage" },
      additionalFields: {
        role: {
          type: "string",
          required: false,
          defaultValue: "buyer",
          input: false,
        },
        sellerStatus: { type: "string", required: false, input: false },
        isBanned: {
          type: "boolean",
          required: false,
          defaultValue: false,
          input: false,
        },
      },
    },
    session: { modelName: "sessions" },
    account: { modelName: "accounts", storeStateStrategy: "cookie" },
    verification: { modelName: "verifications" },

    databaseHooks: {
      user: {
        create: {
          before: async (user, context) => {
            // Role and approval are derived server-side; never from request body.
            const accountType = context?.body?.accountType;
            const role = accountType === "sell" ? "seller" : "buyer";

            if (role === "seller") {
              const application = createSellerApplicationSchema.safeParse(context?.body || {});
              if (!application.success) {
                throw new APIError("BAD_REQUEST", {
                  message: "Seller registration requires business details and an NID or document",
                });
              }
            }

            return {
              data: {
                ...user,
                role,
                sellerStatus: role === "seller" ? "pending" : undefined,
                isBanned: false,
              },
            };
          },
          after: async (user, context) => {
            if (user.role !== "seller") return;
            const application = createSellerApplicationSchema.parse(context?.body || {});
            await createRegistrationApplication(user.id, application);
          },
        },
      },
    },
  });
