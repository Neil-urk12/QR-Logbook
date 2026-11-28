import { Hono } from "hono";

export type Bindings = { DB: D1Database };

const app = new Hono<{ Bindings: Bindings }>().basePath("/api");

app.get("/health", (c) => c.json({ status: "ok" }));

export default app;
