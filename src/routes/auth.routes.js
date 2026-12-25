import { toNodeHandler } from "better-auth/node";

export const mountAuthRoutes = (app, auth) => {
  // Must be registered before express.json() so BetterAuth can read the raw request.
  app.use("/api/auth", toNodeHandler(auth));
};
