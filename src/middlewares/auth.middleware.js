import { loadUserById, resolveIdentity } from "../services/auth.service.js";

const deny = (res, status, error) => res.status(status).json({ error });

export const requireAuth = (auth) => async (req, res, next) => {
  try {
    const identity = await resolveIdentity(auth, req);
    if (!identity) return deny(res, 401, "Authentication required");

    const user = await loadUserById(identity.id);
    if (!user) return deny(res, 401, "Account not found");
    if (user.isBanned) return deny(res, 403, "Account is banned");

    req.user = user;
    req.authMethod = identity.method;
    next();
  } catch (error) {
    next(error);
  }
};

export const requireRole = (...roles) => (req, res, next) => {
  if (!req.user) return deny(res, 401, "Authentication required");
  const legacyBuyer = req.user.role === "user" && roles.includes("buyer");
  if (!roles.includes(req.user.role) && !legacyBuyer) {
    return deny(res, 403, "Forbidden");
  }
  next();
};

export const requireBuyer = requireRole("buyer");

export const requireAdmin = requireRole("admin");

export const requireApprovedSeller = (req, res, next) => {
  if (!req.user) return deny(res, 401, "Authentication required");
  if (req.user.role !== "seller" || req.user.sellerStatus !== "approved") {
    return deny(res, 403, "Only approved sellers can access this resource");
  }
  next();
};
