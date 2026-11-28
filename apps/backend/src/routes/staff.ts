import { Hono } from "hono";
import { requireAuth, requireRole, requireSameOrigin } from "../middleware/auth";
import type { AppEnv } from "../types";

export const staffRoutes = new Hono<AppEnv>();

staffRoutes.use("*", requireSameOrigin, requireAuth);

staffRoutes.get("/session", (c) => {
  return c.json({ user: c.get("authUser") });
});

export const adminRoutes = new Hono<AppEnv>();

adminRoutes.use("*", requireSameOrigin, requireAuth, requireRole("admin"));

adminRoutes.get("/session", (c) => {
  return c.json({ user: c.get("authUser") });
});
