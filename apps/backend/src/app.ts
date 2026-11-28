import { Hono } from "hono";
import { publicVisitsRoutes } from "./routes/public-visits";

export type Bindings = Env;

const app = new Hono<{ Bindings: Env }>().basePath("/api");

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
app.route("/public", publicVisitsRoutes);

export default app;
