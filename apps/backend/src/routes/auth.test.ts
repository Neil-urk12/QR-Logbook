import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { app } from "../app";
import { createDb, sessions, users } from "../db";
import { hashPassword, needsRehash } from "../lib/password";
import {
  SESSION_COOKIE_NAME,
  SESSION_INACTIVITY_SECONDS,
} from "../middleware/auth";
import { createTestDbContext, type TestContext } from "../test/db-harness";
import type { AppBindings } from "../types";

function extractCookiePair(res: Response, name: string): string | null {
  const setCookie = res.headers.get("set-cookie");
  if (!setCookie) return null;
  const match = setCookie.match(new RegExp(`${name}=([^;]+)`));
  return match?.[1] ? `${name}=${match[1]}` : null;
}

describe("staff authentication and session middleware", () => {
  let ctx: TestContext;
  const guardPassword = "guard-secret-password";
  const adminPassword = "admin-secret-password";

  beforeEach(async () => {
    ctx = await createTestDbContext();
    const db = createDb(ctx.env);
    await db.insert(users).values([
      {
        fullName: "Main Gate Guard",
        username: "guard1",
        passwordHash: await hashPassword(guardPassword),
        role: "guard",
        isActive: true,
      },
      {
        fullName: "School Admin",
        username: "admin1",
        passwordHash: await hashPassword(adminPassword),
        role: "admin",
        isActive: true,
      },
    ]);
  });

  afterEach(async () => {
    await ctx.dispose();
  });

  async function loginAs(username: string, password: string, origin = "http://localhost") {
    return app.request(
      `${origin}/api/auth/login`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      },
      ctx.env,
    );
  }

  it("logs in a guard with an HTTP-only cookie and enforces role checks", async () => {
    const loginRes = await loginAs("  Guard1 ", guardPassword, "https://logbook.school.edu");
    expect(loginRes.status).toBe(200);

    const setCookie = loginRes.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(`${SESSION_COOKIE_NAME}=`);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain("Secure");

    const cookie = extractCookiePair(loginRes, SESSION_COOKIE_NAME);
    expect(cookie).not.toBeNull();

    const loginBody = (await loginRes.json()) as {
      user: { username: string; role: string; fullName: string };
    };
    expect(loginBody.user).toMatchObject({
      username: "guard1",
      role: "guard",
      fullName: "Main Gate Guard",
    });

    const staffRes = await app.request(
      "/api/staff/session",
      { headers: { Cookie: cookie! } },
      ctx.env,
    );
    expect(staffRes.status).toBe(200);

    const adminRes = await app.request(
      "/api/admin/session",
      { headers: { Cookie: cookie! } },
      ctx.env,
    );
    expect(adminRes.status).toBe(403);
  });

  it("allows admins onto admin routes and rejects unauthenticated requests", async () => {
    const unauthStaff = await app.request("/api/staff/session", {}, ctx.env);
    expect(unauthStaff.status).toBe(401);

    const meUnauth = await app.request("/api/auth/me", {}, ctx.env);
    expect(meUnauth.status).toBe(200);
    expect(await meUnauth.json()).toEqual({ user: null });

    const loginRes = await loginAs("admin1", adminPassword);
    expect(loginRes.status).toBe(200);
    const cookie = extractCookiePair(loginRes, SESSION_COOKIE_NAME)!;

    const adminRes = await app.request(
      "/api/admin/session",
      { headers: { Cookie: cookie } },
      ctx.env,
    );
    expect(adminRes.status).toBe(200);
  });

  it("locks accounts after 5 failed login attempts and recovers after lockout expiry", async () => {
    for (let i = 0; i < 4; i++) {
      const fail = await loginAs("guard1", "wrong-password");
      expect(fail.status).toBe(401);
    }

    const lockRes = await loginAs("guard1", "wrong-password");
    expect(lockRes.status).toBe(423);
    const lockBody = (await lockRes.json()) as { code: string };
    expect(lockBody.code).toBe("ACCOUNT_LOCKED");

    // Even the correct password is rejected while locked.
    const duringLock = await loginAs("guard1", guardPassword);
    expect(duringLock.status).toBe(423);

    // Once lockedUntil is in the past, valid login succeeds and resets counters.
    const db = createDb(ctx.env);
    await db
      .update(users)
      .set({ lockedUntil: new Date(Date.now() - 10_000) })
      .where(eq(users.username, "guard1"));

    const afterExpiry = await loginAs("guard1", guardPassword);
    expect(afterExpiry.status).toBe(200);

    const [updated] = await db.select().from(users).where(eq(users.username, "guard1"));
    expect(updated?.failedLoginAttempts).toBe(0);
    expect(updated?.lockedUntil).toBeNull();
  });

  it("resets partial failed login attempts to 0 upon a subsequent valid login", async () => {
    const db = createDb(ctx.env);
    for (let i = 0; i < 3; i++) {
      const fail = await loginAs("guard1", "wrong-password");
      expect(fail.status).toBe(401);
    }

    const [beforeSuccess] = await db.select().from(users).where(eq(users.username, "guard1"));
    expect(beforeSuccess?.failedLoginAttempts).toBe(3);
    expect(beforeSuccess?.lockedUntil).toBeNull();
    expect(await db.select().from(sessions)).toHaveLength(0);

    const success = await loginAs("guard1", guardPassword);
    expect(success.status).toBe(200);

    const [afterSuccess] = await db.select().from(users).where(eq(users.username, "guard1"));
    expect(afterSuccess?.failedLoginAttempts).toBe(0);
    expect(afterSuccess?.lockedUntil).toBeNull();
    expect(await db.select().from(sessions)).toHaveLength(1);
  });

  it("enforces the 5-attempt lockout atomically under concurrent failed logins", async () => {
    const responses = await Promise.all(
      Array.from({ length: 7 }, () => loginAs("guard1", "wrong-password")),
    );
    const statuses = responses.map((res) => res.status);

    expect(statuses.filter((status) => status === 401)).toHaveLength(4);
    expect(statuses.filter((status) => status === 423)).toHaveLength(3);

    const db = createDb(ctx.env);
    const [updated] = await db.select().from(users).where(eq(users.username, "guard1"));
    expect(updated?.failedLoginAttempts).toBe(5);
    expect(updated?.lockedUntil).not.toBeNull();
    expect(await db.select().from(sessions)).toHaveLength(0);
  });

  it("returns 400 on malformed JSON and validation errors for /api/auth/login", async () => {
    const malformed = await app.request(
      "http://localhost/api/auth/login",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{not-json",
      },
      ctx.env,
    );
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toMatchObject({ code: "INVALID_JSON" });

    const invalidFields = await loginAs("   ", "");
    expect(invalidFields.status).toBe(400);
    const invalidBody = (await invalidFields.json()) as {
      code: string;
      fieldErrors: Record<string, string>;
    };
    expect(invalidBody.code).toBe("VALIDATION_ERROR");
    expect(invalidBody.fieldErrors.username).toBeTruthy();
    expect(invalidBody.fieldErrors.password).toBeTruthy();

    const db = createDb(ctx.env);
    expect(await db.select().from(sessions)).toHaveLength(0);
  });

  it("rejects unknown and deactivated accounts without creating sessions", async () => {
    const db = createDb(ctx.env);
    await db.update(users).set({ isActive: false }).where(eq(users.username, "guard1"));

    const unknown = await loginAs("nobody", "any-password");
    expect(unknown.status).toBe(401);
    expect(unknown.headers.get("set-cookie")).toBeNull();

    const inactive = await loginAs("guard1", guardPassword);
    expect(inactive.status).toBe(401);
    expect(inactive.headers.get("set-cookie")).toBeNull();

    expect(await db.select().from(sessions)).toHaveLength(0);
  });

  it("enforces login rate limiting using a single per-IP bucket", async () => {
    const seenKeys: string[] = [];
    const throttledEnv: AppBindings = {
      ...ctx.env,
      LOGIN_RATE_LIMITER: {
        limit: async ({ key }) => {
          seenKeys.push(key);
          return { success: false };
        },
      },
    };

    const res = await app.request(
      "/api/auth/login",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "guard1", password: guardPassword }),
      },
      throttledEnv,
    );

    expect(res.status).toBe(429);
    expect(seenKeys).toEqual(["login-ip:local"]);
  });

  it("expires inactive sessions, refreshes active ones, and invalidates deactivated users mid-session", async () => {
    const loginRes = await loginAs("guard1", guardPassword);
    const cookie = extractCookiePair(loginRes, SESSION_COOKIE_NAME)!;
    const sessionId = cookie.split("=")[1]!;

    const db = createDb(ctx.env);
    // Simulate a session approaching inactivity timeout -> should refresh on activity.
    const staleExpiry = new Date(
      Math.floor((Date.now() + (SESSION_INACTIVITY_SECONDS - 120) * 1000) / 1000) * 1000,
    );
    await db.update(sessions).set({ expiresAt: staleExpiry }).where(eq(sessions.id, sessionId));

    const refreshRes = await app.request(
      "/api/staff/session",
      { headers: { Cookie: cookie } },
      ctx.env,
    );
    expect(refreshRes.status).toBe(200);
    expect(refreshRes.headers.get("set-cookie")).toContain(SESSION_COOKIE_NAME);

    const [refreshedRow] = await db.select().from(sessions).where(eq(sessions.id, sessionId));
    expect(refreshedRow!.expiresAt.getTime()).toBeGreaterThan(staleExpiry.getTime());

    // Simulate expired session.
    await db
      .update(sessions)
      .set({ expiresAt: new Date(Date.now() - 5_000) })
      .where(eq(sessions.id, sessionId));

    const expiredRes = await app.request(
      "/api/staff/session",
      { headers: { Cookie: cookie } },
      ctx.env,
    );
    expect(expiredRes.status).toBe(401);
    const deletedRows = await db.select().from(sessions).where(eq(sessions.id, sessionId));
    expect(deletedRows).toHaveLength(0);

    // Deactivating a signed-in user invalidates their active session immediately.
    const adminLogin = await loginAs("admin1", adminPassword);
    const adminCookie = extractCookiePair(adminLogin, SESSION_COOKIE_NAME)!;
    await db.update(users).set({ isActive: false }).where(eq(users.username, "admin1"));

    const afterDeactivate = await app.request(
      "/api/admin/session",
      { headers: { Cookie: adminCookie } },
      ctx.env,
    );
    expect(afterDeactivate.status).toBe(401);
  });

  it("logs out by deleting the session and rejects cross-origin state-changing requests", async () => {
    const crossOrigin = await app.request(
      "http://localhost/api/auth/login",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://evil.example",
        },
        body: JSON.stringify({ username: "guard1", password: guardPassword }),
      },
      ctx.env,
    );
    expect(crossOrigin.status).toBe(403);

    const crossSiteFetchMetadata = await app.request(
      "http://localhost/api/auth/login",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Sec-Fetch-Site": "cross-site",
        },
        body: JSON.stringify({ username: "guard1", password: guardPassword }),
      },
      ctx.env,
    );
    expect(crossSiteFetchMetadata.status).toBe(403);

    const sameOriginFetchMetadata = await app.request(
      "http://localhost/api/auth/login",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Sec-Fetch-Site": "same-origin",
        },
        body: JSON.stringify({ username: "guard1", password: guardPassword }),
      },
      ctx.env,
    );
    expect(sameOriginFetchMetadata.status).toBe(200);

    const proxyMismatchWithoutHeader = await app.request(
      "http://logbook.school.edu/api/auth/login",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://logbook.school.edu",
        },
        body: JSON.stringify({ username: "guard1", password: guardPassword }),
      },
      ctx.env,
    );
    expect(proxyMismatchWithoutHeader.status).toBe(403);

    const behindTlsProxy = await app.request(
      "http://logbook.school.edu/api/auth/login",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://logbook.school.edu",
          "X-Forwarded-Proto": "https",
        },
        body: JSON.stringify({ username: "guard1", password: guardPassword }),
      },
      ctx.env,
    );
    expect(behindTlsProxy.status).toBe(200);

    const loginRes = await loginAs("guard1", guardPassword);
    const cookie = extractCookiePair(loginRes, SESSION_COOKIE_NAME)!;

    const logoutRes = await app.request(
      "/api/auth/logout",
      {
        method: "POST",
        headers: { Cookie: cookie },
      },
      ctx.env,
    );
    expect(logoutRes.status).toBe(200);

    const afterLogout = await app.request(
      "/api/staff/session",
      { headers: { Cookie: cookie } },
      ctx.env,
    );
    expect(afterLogout.status).toBe(401);
  });

  it("rehashes legacy iteration-count passwords transparently on login", async () => {
    const db = createDb(ctx.env);
    // Simulate a legacy 50k-iteration PBKDF2 hash via Web Crypto.
    const salt = new Uint8Array(16);
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode("legacy-pass"),
      "PBKDF2",
      false,
      ["deriveBits"],
    );
    const bits = await crypto.subtle.deriveBits(
      { name: "PBKDF2", salt, iterations: 50_000, hash: "SHA-256" },
      key,
      256,
    );
    const toB64 = (arr: Uint8Array) => btoa(String.fromCharCode(...arr));
    const legacyHash = `pbkdf2-sha256$50000$${toB64(salt)}$${toB64(new Uint8Array(bits))}`;

    await db.insert(users).values({
      fullName: "Legacy Guard",
      username: "legacy_guard",
      passwordHash: legacyHash,
      role: "guard",
      isActive: true,
    });

    expect(needsRehash(legacyHash)).toBe(true);
    const loginRes = await loginAs("legacy_guard", "legacy-pass");
    expect(loginRes.status).toBe(200);

    const [updated] = await db.select().from(users).where(eq(users.username, "legacy_guard"));
    expect(needsRehash(updated!.passwordHash)).toBe(false);
    expect(updated!.passwordHash).toMatch(/^pbkdf2-sha256\$100000\$/);
  });
});
