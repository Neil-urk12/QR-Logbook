import { Hono } from "hono";
import { adminRoutes } from "./routes/admin";
import { authRoutes } from "./routes/auth";
import { publicVisitsRoutes } from "./routes/public-visits";
import { staffRoutes } from "./routes/staff";
import type { AppBindings, AppEnv } from "./types";

export type Bindings = AppBindings;

const app = new Hono<AppEnv>().basePath("/api");

app.onError((error, c) => {
  console.error(
    JSON.stringify({
      message: "unhandled api error",
      path: c.req.path,
      error: error instanceof Error ? error.message : String(error),
    }),
  );
  return c.json({ error: "Internal server error" }, 500);
});

app.get("/health", (c) => c.json({ status: "ok" }));
app.route("/auth", authRoutes);
app.route("/staff", staffRoutes);
app.route("/admin", adminRoutes);
app.route("/public", publicVisitsRoutes);

export default app;
