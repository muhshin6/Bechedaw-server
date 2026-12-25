import { fromNodeHeaders } from "better-auth/node";
import { User } from "../models/User.js";

const getBearerToken = (req) => {
  const header = req.get("authorization") || "";
  return header.startsWith("Bearer ") ? header.slice(7).trim() : null;
};

/**
 * Resolves identity using BetterAuth APIs only.
 * Bearer tokens are verified by BetterAuth's JWT plugin (JWKS + signature +
 * issuer/audience); otherwise BetterAuth validates the session cookie/token.
 */
export const resolveIdentity = async (auth, req) => {
  const token = getBearerToken(req);

  if (token) {
    const { payload } = await auth.api.verifyJWT({ body: { token } });
    if (!payload?.sub) return null;
    return { id: payload.sub, method: "jwt" };
  }

  const result = await auth.api.getSession({
    headers: fromNodeHeaders(req.headers),
  });
  if (!result?.user?.id) return null;
  return { id: result.user.id, method: "session" };
};

// BetterAuth stores string IDs in `_id`; Mongoose would cast this to ObjectId.
export const loadUserById = (id) =>
  typeof id === "string" ? User.collection.findOne({ _id: id }) : null;
