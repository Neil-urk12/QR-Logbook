import type { Context } from "hono";
import type { AppEnv } from "../types";

export async function parseJsonBody(
  c: Context<AppEnv>,
): Promise<{ ok: true; data: unknown } | { ok: false }> {
  try {
    return { ok: true, data: await c.req.json() };
  } catch {
    return { ok: false };
  }
}

export async function enforceRateLimit(
  c: Context<AppEnv>,
  limiter: RateLimit | undefined,
  key: string,
  errorMessage: string,
) {
  if (!limiter) return null;
  const outcome = await limiter.limit({ key });
  if (!outcome.success) {
    return c.json({ code: "RATE_LIMITED", error: errorMessage }, 429);
  }
  return null;
}
