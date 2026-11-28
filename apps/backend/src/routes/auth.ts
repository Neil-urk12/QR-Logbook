import { and, eq, lte, sql } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { getCookie } from "hono/cookie";
import { z } from "zod";
import { createDb, sessions, users } from "../db";
import { DUMMY_HASH, hashPassword, needsRehash, verifyPassword } from "../lib/password";
import { generateToken, nowTimestamp } from "../lib/tokens";
import { extractFieldErrors } from "../lib/visit-validation";
import {
  clearSessionCookie,
  requireSameOrigin,
  resolveSession,
  SESSION_COOKIE_NAME,
  SESSION_INACTIVITY_SECONDS,
  setSessionCookie,
} from "../middleware/auth";
import type { AppEnv } from "../types";

const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_DURATION_SECONDS = 15 * 60;

const loginSchema = z.object({
  username: z.string().trim().min(1, "Enter your username.").max(64, "Username is too long."),
  password: z.string().min(1, "Enter your password.").max(200, "Password is too long."),
});

async function checkLoginRateLimit(c: Context<AppEnv>) {
  const limiter = c.env.LOGIN_RATE_LIMITER;
  if (!limiter) return null;

  const clientIp = c.req.header("CF-Connecting-IP") ?? "local";
  const outcome = await limiter.limit({ key: `login-ip:${clientIp}` });

  if (!outcome.success) {
    return c.json(
      {
        code: "RATE_LIMITED",
        error: "Too many login attempts. Please wait a minute and try again.",
      },
      429,
    );
  }
  return null;
}

export const authRoutes = new Hono<AppEnv>();

authRoutes.use("*", requireSameOrigin);

authRoutes.post("/login", async (c) => {
  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json({ code: "INVALID_JSON", error: "Invalid request body." }, 400);
  }

  const parsed = loginSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json(
      {
        code: "VALIDATION_ERROR",
        error: "Enter your username and password.",
        fieldErrors: extractFieldErrors(parsed.error),
      },
      400,
    );
  }

  const normalizedUsername = parsed.data.username.toLowerCase();
  const limited = await checkLoginRateLimit(c);
  if (limited) return limited;

  const db = createDb(c.env.DB);
  const [user] = await db
    .select()
    .from(users)
    .where(eq(users.username, normalizedUsername))
    .limit(1);

  const now = nowTimestamp();

  if (!user || !user.isActive) {
    await verifyPassword(parsed.data.password, DUMMY_HASH);
    return c.json({ code: "INVALID_CREDENTIALS", error: "Invalid username or password." }, 401);
  }

  if (user.lockedUntil && user.lockedUntil.getTime() > now.getTime()) {
    await verifyPassword(parsed.data.password, DUMMY_HASH);
    return c.json(
      {
        code: "ACCOUNT_LOCKED",
        error:
          "Account locked after repeated failed attempts. Try again later or contact an administrator.",
        lockedUntil: user.lockedUntil.toISOString(),
      },
      423,
    );
  }

  const validPassword = await verifyPassword(parsed.data.password, user.passwordHash);
  if (!validPassword) {
    const failureNow = nowTimestamp();
    const failureNowSec = Math.floor(failureNow.getTime() / 1000);
    const lockUntilSec = failureNowSec + LOCKOUT_DURATION_SECONDS;

    const nextAttemptsExpr = sql<number>`CASE
      WHEN ${users.lockedUntil} IS NOT NULL AND ${users.lockedUntil} <= ${failureNowSec} THEN 1
      ELSE ${users.failedLoginAttempts} + 1
    END`;

    const [updatedFailure] = await db
      .update(users)
      .set({
        failedLoginAttempts: nextAttemptsExpr,
        lockedUntil: sql<Date | null>`CASE
          WHEN (${nextAttemptsExpr}) >= ${MAX_FAILED_ATTEMPTS} THEN ${lockUntilSec}
          ELSE NULL
        END`,
      })
      .where(
        and(
          eq(users.id, user.id),
          sql`(${users.lockedUntil} IS NULL OR ${users.lockedUntil} <= ${failureNowSec})`,
        ),
      )
      .returning({
        failedLoginAttempts: users.failedLoginAttempts,
        lockedUntil: users.lockedUntil,
      });

    if (!updatedFailure) {
      const [current] = await db
        .select({ lockedUntil: users.lockedUntil })
        .from(users)
        .where(eq(users.id, user.id))
        .limit(1);

      if (current?.lockedUntil && current.lockedUntil.getTime() > failureNow.getTime()) {
        return c.json(
          {
            code: "ACCOUNT_LOCKED",
            error:
              "Account locked after repeated failed attempts. Try again later or contact an administrator.",
            lockedUntil: current.lockedUntil.toISOString(),
          },
          423,
        );
      }

      return c.json({ code: "INVALID_CREDENTIALS", error: "Invalid username or password." }, 401);
    }

    if (updatedFailure.failedLoginAttempts >= MAX_FAILED_ATTEMPTS && updatedFailure.lockedUntil) {
      return c.json(
        {
          code: "ACCOUNT_LOCKED",
          error:
            "Account locked after repeated failed attempts. Try again in 15 minutes or contact an administrator.",
          lockedUntil: updatedFailure.lockedUntil.toISOString(),
        },
        423,
      );
    }

    return c.json({ code: "INVALID_CREDENTIALS", error: "Invalid username or password." }, 401);
  }

  const updatedUserFields: {
    failedLoginAttempts: number;
    lockedUntil: Date | null;
    passwordHash?: string;
  } = {
    failedLoginAttempts: 0,
    lockedUntil: null,
  };
  if (needsRehash(user.passwordHash)) {
    updatedUserFields.passwordHash = await hashPassword(parsed.data.password);
  }

  const sessionId = generateToken(32);
  const expiresAt = new Date(now.getTime() + SESSION_INACTIVITY_SECONDS * 1000);

  await db.batch([
    db.update(users).set(updatedUserFields).where(eq(users.id, user.id)),
    db.delete(sessions).where(and(eq(sessions.userId, user.id), lte(sessions.expiresAt, now))),
    db.insert(sessions).values({
      id: sessionId,
      userId: user.id,
      expiresAt,
    }),
  ]);

  setSessionCookie(c, sessionId);

  return c.json({
    user: {
      id: user.id,
      fullName: user.fullName,
      username: user.username,
      role: user.role,
    },
  });
});

authRoutes.post("/logout", async (c) => {
  const sessionId = getCookie(c, SESSION_COOKIE_NAME);
  if (sessionId) {
    const db = createDb(c.env.DB);
    await db.delete(sessions).where(eq(sessions.id, sessionId));
  }
  clearSessionCookie(c);
  return c.json({ ok: true });
});

authRoutes.get("/me", async (c) => {
  const resolved = await resolveSession(c);
  return c.json({ user: resolved?.user ?? null });
});
