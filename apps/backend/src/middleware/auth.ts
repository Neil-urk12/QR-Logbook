import { eq } from "drizzle-orm";
import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createDb, sessions, users } from "../db";
import { nowTimestamp } from "../lib/tokens";
import type { AppEnv, AuthUser, StaffRole } from "../types";

export const SESSION_COOKIE_NAME = "vl_session";
export const SESSION_INACTIVITY_SECONDS = 60 * 60;
const SESSION_REFRESH_THRESHOLD_SECONDS = 60;

function isSecureRequest(c: Context<AppEnv>): boolean {
  const forwardedProto = c.req.header("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  if (forwardedProto === "https") return true;
  return new URL(c.req.url).protocol === "https:";
}

export function setSessionCookie(c: Context<AppEnv>, sessionId: string) {
  setCookie(c, SESSION_COOKIE_NAME, sessionId, {
    httpOnly: true,
    sameSite: "Lax",
    path: "/",
    secure: isSecureRequest(c),
    maxAge: SESSION_INACTIVITY_SECONDS,
  });
}

export function clearSessionCookie(c: Context<AppEnv>) {
  deleteCookie(c, SESSION_COOKIE_NAME, {
    path: "/",
    httpOnly: true,
    sameSite: "Lax",
    secure: isSecureRequest(c),
  });
}

export async function resolveSession(
  c: Context<AppEnv>,
  options: { refresh?: boolean } = {},
): Promise<{ sessionId: string; user: AuthUser } | null> {
  const { refresh = true } = options;
  const sessionId = getCookie(c, SESSION_COOKIE_NAME);
  if (!sessionId) return null;

  const db = createDb(c.env.DB);
  const [row] = await db
    .select({
      sessionId: sessions.id,
      expiresAt: sessions.expiresAt,
      userId: users.id,
      fullName: users.fullName,
      username: users.username,
      role: users.role,
      isActive: users.isActive,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(eq(sessions.id, sessionId))
    .limit(1);

  if (!row) {
    clearSessionCookie(c);
    return null;
  }

  const now = nowTimestamp();
  if (row.expiresAt.getTime() <= now.getTime() || !row.isActive) {
    await db.delete(sessions).where(eq(sessions.id, sessionId));
    clearSessionCookie(c);
    return null;
  }

  const nextExpiresAt = new Date(now.getTime() + SESSION_INACTIVITY_SECONDS * 1000);
  if (
    refresh &&
    nextExpiresAt.getTime() - row.expiresAt.getTime() >= SESSION_REFRESH_THRESHOLD_SECONDS * 1000
  ) {
    await db
      .update(sessions)
      .set({ expiresAt: nextExpiresAt })
      .where(eq(sessions.id, sessionId));
    setSessionCookie(c, sessionId);
  }

  return {
    sessionId,
    user: {
      id: row.userId,
      fullName: row.fullName,
      username: row.username,
      role: row.role,
    },
  };
}

export const requireSameOrigin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const method = c.req.method.toUpperCase();
  if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
    const origin = c.req.header("Origin");
    if (origin) {
      let originHost: string | null = null;
      try {
        originHost = new URL(origin).origin;
      } catch {
        originHost = null;
      }
      const expectedUrl = new URL(c.req.url);
      if (isSecureRequest(c)) {
        expectedUrl.protocol = "https:";
      }
      if (originHost !== expectedUrl.origin) {
        return c.json({ code: "FORBIDDEN", error: "Cross-origin request rejected." }, 403);
      }
    } else {
      const secFetchSite = c.req.header("Sec-Fetch-Site")?.trim().toLowerCase();
      if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
        return c.json({ code: "FORBIDDEN", error: "Cross-origin request rejected." }, 403);
      }
    }
  }
  await next();
};

export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  // Background polling checks auth without extending inactivity timeout.
  const isPoll = c.req.method === "GET" && c.req.header("X-Poll") === "1";
  const resolved = await resolveSession(c, { refresh: !isPoll });
  if (!resolved) {
    return c.json({ code: "UNAUTHENTICATED", error: "Sign in required." }, 401);
  }

  c.set("authUser", resolved.user);
  c.set("sessionId", resolved.sessionId);
  await next();
};

export function requireRole(...roles: StaffRole[]): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const user = c.get("authUser");
    if (!user || !roles.includes(user.role)) {
      return c.json(
        { code: "FORBIDDEN", error: "You do not have permission to access this resource." },
        403,
      );
    }
    await next();
  };
}
