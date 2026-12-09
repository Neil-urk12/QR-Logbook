import { Hono } from "hono";
import { handleScheduledEvent } from "./lib/scheduled";
import { adminRoutes } from "./routes/admin";
import { authRoutes } from "./routes/auth";
import { publicVisitsRoutes } from "./routes/public-visits";
import { staffRoutes } from "./routes/staff";
import type { AppBindings, AppEnv } from "./types";

export type Bindings = AppBindings;

export const app = new Hono<AppEnv>().basePath("/api");

app.onError((error, c) => {
  console.error(
    JSON.stringify({
      message: "unhandled api error",
      path: c.req.path,
      error: error instanceof Error ? error.message : String(error),
      // Drizzle wraps driver errors; the real reason lives in `cause`.
      cause: error instanceof Error && error.cause ? String(error.cause) : undefined,
    }),
  );
  return c.json({ error: "Internal server error" }, 500);
});

app.get("/health", (c) => c.json({ status: "ok" }));
app.route("/auth", authRoutes);
app.route("/staff", staffRoutes);
app.route("/admin", adminRoutes);
app.route("/public", publicVisitsRoutes);

export async function runScheduled(
  controller: Pick<ScheduledController, "cron">,
  env: AppBindings,
): Promise<void> {
  try {
    await handleScheduledEvent(controller.cron, env);
  } catch (error) {
    console.error(
      JSON.stringify({
        message: "scheduled handler failed",
        cron: controller.cron,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    throw error;
  }
}

export default {
  fetch: app.fetch,
  async scheduled(controller, env, _ctx) {
    await runScheduled(controller, env);
  },
} satisfies ExportedHandler<AppBindings>;
