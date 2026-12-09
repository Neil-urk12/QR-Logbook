import type { InArgs, InStatement } from "@libsql/client";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { app } from "../app";
import {
  auditLogs,
  createDb,
  destinations,
  gateCodes,
  sessions,
  users,
  visitDestinations,
  visits,
} from "../db";
import { hashPassword } from "../lib/password";
import { SESSION_COOKIE_NAME } from "../middleware/auth";
import { createTestDbContext, seedGateCode, type TestContext } from "../test/db-harness";

function extractCookiePair(res: Response, name: string): string {
  const setCookie = res.headers.get("set-cookie") ?? "";
  const match = setCookie.match(new RegExp(`${name}=([^;]+)`));
  if (!match?.[1]) throw new Error(`Missing cookie ${name}`);
  return `${name}=${match[1]}`;
}

describe("admin tools API (FR-24 to FR-28)", () => {
  let ctx: TestContext;
  let adminId: number;
  let guardId: number;
  let adminCookie: string;
  let guardCookie: string;

  beforeEach(async () => {
    ctx = await createTestDbContext();
    const db = createDb(ctx.env);
    const [admin] = await db
      .insert(users)
      .values({
        fullName: "Principal Admin",
        username: "admin1",
        passwordHash: await hashPassword("admin-pass-1234"),
        role: "admin",
        isActive: true,
      })
      .returning();
    const [guard] = await db
      .insert(users)
      .values({
        fullName: "Main Gate Guard",
        username: "guard1",
        passwordHash: await hashPassword("guard-pass-1234"),
        role: "guard",
        isActive: true,
      })
      .returning();
    adminId = admin!.id;
    guardId = guard!.id;

    const adminLogin = await app.request(
      "/api/auth/login",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "admin1", password: "admin-pass-1234" }),
      },
      ctx.env,
    );
    adminCookie = extractCookiePair(adminLogin, SESSION_COOKIE_NAME);

    const guardLogin = await app.request(
      "/api/auth/login",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "guard1", password: "guard-pass-1234" }),
      },
      ctx.env,
    );
    guardCookie = extractCookiePair(guardLogin, SESSION_COOKIE_NAME);
  });

  afterEach(async () => {
    await ctx.dispose();
  });

  it("blocks unauthenticated and guard requests across admin endpoints", async () => {
    const endpoints: Array<[string, RequestInit?]> = [
      ["/api/admin/users"],
      ["/api/admin/users", { method: "POST", body: "{}" }],
      ["/api/admin/destinations"],
      ["/api/admin/settings/closing-time"],
      ["/api/admin/audit-logs"],
      ["/api/admin/gate-codes"],
      ["/api/admin/gate-codes/regenerate", { method: "POST", body: "{}" }],
      ["/api/admin/visits/1", { method: "PATCH", body: "{}" }],
      ["/api/admin/visits/1", { method: "DELETE" }],
    ];

    for (const [path, init] of endpoints) {
      const unauth = await app.request(path, init, ctx.env);
      expect(unauth.status).toBe(401);

      const asGuard = await app.request(
        path,
        {
          ...init,
          headers: {
            Cookie: guardCookie,
            ...(init?.body ? { "Content-Type": "application/json" } : {}),
          },
        },
        ctx.env,
      );
      expect(asGuard.status).toBe(403);
    }
  });

  it("manages staff accounts: create, promote/demote, deactivate, and revoke sessions (FR-24)", async () => {
    // Create a new guard account.
    const createRes = await app.request(
      "/api/admin/users",
      {
        method: "POST",
        headers: { Cookie: adminCookie, "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: "Guard Two",
          username: " Guard_Two ",
          role: "guard",
          password: "strong-password-99",
        }),
      },
      ctx.env,
    );
    expect(createRes.status).toBe(201);
    const createdBody = (await createRes.json()) as {
      user: { id: number; username: string; role: string; isActive: boolean };
    };
    expect(createdBody.user.username).toBe("guard_two");
    expect(createdBody.user.role).toBe("guard");
    expect(createdBody.user.isActive).toBe(true);

    // Duplicate username returns 409.
    const dupRes = await app.request(
      "/api/admin/users",
      {
        method: "POST",
        headers: { Cookie: adminCookie, "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: "Duplicate",
          username: "guard_two",
          role: "guard",
          password: "strong-password-99",
        }),
      },
      ctx.env,
    );
    expect(dupRes.status).toBe(409);

    // Newly created account can sign in.
    const newLogin = await app.request(
      "/api/auth/login",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "guard_two", password: "strong-password-99" }),
      },
      ctx.env,
    );
    expect(newLogin.status).toBe(200);
    const newCookie = extractCookiePair(newLogin, SESSION_COOKIE_NAME);

    // Admin cannot deactivate or demote themselves.
    const selfDeactivate = await app.request(
      `/api/admin/users/${adminId}`,
      {
        method: "PATCH",
        headers: { Cookie: adminCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: false }),
      },
      ctx.env,
    );
    expect(selfDeactivate.status).toBe(400);

    const selfDemote = await app.request(
      `/api/admin/users/${adminId}`,
      {
        method: "PATCH",
        headers: { Cookie: adminCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ role: "guard" }),
      },
      ctx.env,
    );
    expect(selfDemote.status).toBe(400);

    // Promote guard_two to admin, then deactivate them and verify active sessions are deleted.
    const promoteRes = await app.request(
      `/api/admin/users/${createdBody.user.id}`,
      {
        method: "PATCH",
        headers: { Cookie: adminCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ role: "admin" }),
      },
      ctx.env,
    );
    expect(promoteRes.status).toBe(200);
    expect(((await promoteRes.json()) as { user: { role: string } }).user.role).toBe("admin");

    const deactivateRes = await app.request(
      `/api/admin/users/${createdBody.user.id}`,
      {
        method: "PATCH",
        headers: { Cookie: adminCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: false }),
      },
      ctx.env,
    );
    expect(deactivateRes.status).toBe(200);

    const db = createDb(ctx.env);
    const remainingSessions = await db
      .select()
      .from(sessions)
      .where(eq(sessions.userId, createdBody.user.id));
    expect(remainingSessions).toHaveLength(0);

    const revokedCheck = await app.request(
      "/api/staff/session",
      { headers: { Cookie: newCookie } },
      ctx.env,
    );
    expect(revokedCheck.status).toBe(401);
  });

  it("manages destinations and protects the Other destination (FR-25)", async () => {
    const createRes = await app.request(
      "/api/admin/destinations",
      {
        method: "POST",
        headers: { Cookie: adminCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Science Lab" }),
      },
      ctx.env,
    );
    expect(createRes.status).toBe(201);
    const created = ((await createRes.json()) as { destination: { id: number; name: string } })
      .destination;
    expect(created.name).toBe("Science Lab");

    // Case-insensitive duplicate rejection.
    const dupRes = await app.request(
      "/api/admin/destinations",
      {
        method: "POST",
        headers: { Cookie: adminCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "science lab" }),
      },
      ctx.env,
    );
    expect(dupRes.status).toBe(409);

    // Rename & deactivate Science Lab.
    const updateRes = await app.request(
      `/api/admin/destinations/${created.id}`,
      {
        method: "PATCH",
        headers: { Cookie: adminCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "STEM Lab", isActive: false }),
      },
      ctx.env,
    );
    expect(updateRes.status).toBe(200);
    const updated = ((await updateRes.json()) as {
      destination: { name: string; isActive: boolean };
    }).destination;
    expect(updated.name).toBe("STEM Lab");
    expect(updated.isActive).toBe(false);

    // Deactivated destination disappears from public/staff active options.
    const optionsRes = await app.request(
      "/api/staff/visit-options",
      { headers: { Cookie: guardCookie } },
      ctx.env,
    );
    const optionsBody = (await optionsRes.json()) as {
      destinations: Array<{ id: number; name: string; isOther: boolean }>;
    };
    expect(optionsBody.destinations.some((d) => d.id === created.id)).toBe(false);

    // "Other" cannot be renamed or deactivated.
    const otherDest = optionsBody.destinations.find((d) => d.isOther)!;
    const protectOther = await app.request(
      `/api/admin/destinations/${otherDest.id}`,
      {
        method: "PATCH",
        headers: { Cookie: adminCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: false }),
      },
      ctx.env,
    );
    expect(protectOther.status).toBe(400);
  });

  it("reads and updates the daily closing time (FR-26)", async () => {
    const initialRes = await app.request(
      "/api/admin/settings/closing-time",
      { headers: { Cookie: adminCookie } },
      ctx.env,
    );
    expect(initialRes.status).toBe(200);
    expect(((await initialRes.json()) as { closingTime: string }).closingTime).toBe("17:00");

    const invalidRes = await app.request(
      "/api/admin/settings/closing-time",
      {
        method: "PUT",
        headers: { Cookie: adminCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ closingTime: "25:99" }),
      },
      ctx.env,
    );
    expect(invalidRes.status).toBe(400);

    const updateRes = await app.request(
      "/api/admin/settings/closing-time",
      {
        method: "PUT",
        headers: { Cookie: adminCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ closingTime: "18:30" }),
      },
      ctx.env,
    );
    expect(updateRes.status).toBe(200);
    const body = (await updateRes.json()) as {
      closingTime: string;
      updatedBy: { id: number; username: string } | null;
    };
    expect(body.closingTime).toBe("18:30");
    expect(body.updatedBy?.id).toBe(adminId);
  });

  it("edits and deletes visits with validation and persistent audit logs (FR-27)", async () => {
    const db = createDb(ctx.env);
    const [registrar] = await db
      .select()
      .from(destinations)
      .where(eq(destinations.name, "Registrar"));
    const [cashier] = await db
      .select()
      .from(destinations)
      .where(eq(destinations.name, "Cashier"));

    // Create an inactive destination already linked to the visit to ensure historical edits work.
    const [legacyDest] = await db
      .insert(destinations)
      .values({ name: "Old Annex", isActive: false })
      .returning();

    const checkInTime = new Date("2026-11-30T01:00:00.000Z");
    const [guardian] = await db
      .insert(visits)
      .values({
        checkoutToken: "tok-admin-guardian",
        fullName: "Original Name",
        contactNumber: "09171112233",
        purpose: "payment",
        personVisited: "Old Person",
        entryMethod: "manual",
        registeredBy: guardId,
        checkedInAt: checkInTime,
      })
      .returning();

    const [child] = await db
      .insert(visits)
      .values({
        checkoutToken: "tok-admin-child",
        fullName: "Linked Child",
        contactNumber: "09171112233",
        purpose: "payment",
        accompaniedByVisitId: guardian!.id,
        entryMethod: "manual",
        registeredBy: guardId,
        checkedInAt: checkInTime,
      })
      .returning();

    await db.insert(visitDestinations).values([
      { visitId: guardian!.id, destinationId: legacyDest!.id },
      { visitId: child!.id, destinationId: registrar!.id },
    ]);

    // Reject invalid calendar dates (no silent Feb 30 rollover).
    const invalidCalendarDate = await app.request(
      `/api/admin/visits/${guardian!.id}`,
      {
        method: "PATCH",
        headers: { Cookie: adminCookie, "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: "Updated Name",
          contactNumber: "09171112233",
          purpose: "payment",
          destinations: [{ destinationId: legacyDest!.id }],
          checkedInAt: "2026-02-30T10:00:00Z",
          checkedOutAt: null,
        }),
      },
      ctx.env,
    );
    expect(invalidCalendarDate.status).toBe(400);
    const invalidDateBody = (await invalidCalendarDate.json()) as {
      fieldErrors: Record<string, string>;
    };
    expect(invalidDateBody.fieldErrors.checkedInAt).toBeTruthy();

    // Reject edit when checkedOutAt is earlier than checkedInAt (FR-16).
    const invalidTimes = await app.request(
      `/api/admin/visits/${guardian!.id}`,
      {
        method: "PATCH",
        headers: { Cookie: adminCookie, "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: "Updated Name",
          contactNumber: "09171112233",
          purpose: "payment",
          destinations: [{ destinationId: legacyDest!.id }],
          checkedInAt: "2026-11-30T02:00:00.000Z",
          checkedOutAt: "2026-11-30T01:30:00.000Z",
        }),
      },
      ctx.env,
    );
    expect(invalidTimes.status).toBe(400);

    // Reject future times: a future check-in would block every check-out until it arrives.
    const future = new Date(Date.now() + 60 * 60_000).toISOString();
    for (const times of [
      { checkedInAt: future, checkedOutAt: null },
      { checkedInAt: "2026-11-30T01:00:00.000Z", checkedOutAt: future },
    ]) {
      const futureRes = await app.request(
        `/api/admin/visits/${child!.id}`,
        {
          method: "PATCH",
          headers: { Cookie: adminCookie, "Content-Type": "application/json" },
          body: JSON.stringify({
            fullName: "Linked Child",
            contactNumber: "09171112233",
            purpose: "payment",
            destinations: [{ destinationId: registrar!.id }],
            ...times,
          }),
        },
        ctx.env,
      );
      expect(futureRes.status).toBe(400);
      const futureBody = (await futureRes.json()) as { fieldErrors: Record<string, string> };
      expect(futureBody.fieldErrors[times.checkedOutAt ? "checkedOutAt" : "checkedInAt"]).toMatch(
        /cannot be in the future/,
      );
    }

    // Valid edit keeping existing inactive destination + adding Cashier and setting checkout time.
    const editRes = await app.request(
      `/api/admin/visits/${guardian!.id}`,
      {
        method: "PATCH",
        headers: { Cookie: adminCookie, "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: "Updated Guardian",
          contactNumber: "09179990000",
          purpose: "other",
          purposeOther: "Transcript pickup",
          personVisited: "Ms. Cruz",
          destinations: [{ destinationId: legacyDest!.id }, { destinationId: cashier!.id }],
          checkedInAt: "2026-11-30T01:00:00.000Z",
          checkedOutAt: "2026-11-30T02:15:00.000Z",
        }),
      },
      ctx.env,
    );
    expect(editRes.status).toBe(200);
    const editBody = (await editRes.json()) as {
      visit: { fullName: string; purposeOther: string | null; checkedOutAt: string | null };
    };
    expect(editBody.visit.fullName).toBe("Updated Guardian");
    expect(editBody.visit.purposeOther).toBe("Transcript pickup");
    expect(editBody.visit.checkedOutAt).toBe("2026-11-30T02:15:00.000Z");

    // Guardian with linked child cannot be deleted until the child is deleted.
    const blockedDelete = await app.request(
      `/api/admin/visits/${guardian!.id}`,
      { method: "DELETE", headers: { Cookie: adminCookie } },
      ctx.env,
    );
    expect(blockedDelete.status).toBe(409);

    // Delete child first, then guardian.
    const deleteChild = await app.request(
      `/api/admin/visits/${child!.id}`,
      { method: "DELETE", headers: { Cookie: adminCookie } },
      ctx.env,
    );
    expect(deleteChild.status).toBe(200);

    const deleteGuardian = await app.request(
      `/api/admin/visits/${guardian!.id}`,
      { method: "DELETE", headers: { Cookie: adminCookie } },
      ctx.env,
    );
    expect(deleteGuardian.status).toBe(200);

    // Audit log keeps all 3 entries even after the visits are deleted.
    const auditRes = await app.request(
      "/api/admin/audit-logs?page=1&pageSize=10",
      { headers: { Cookie: adminCookie } },
      ctx.env,
    );
    expect(auditRes.status).toBe(200);
    const auditBody = (await auditRes.json()) as {
      total: number;
      logs: Array<{
        action: string;
        visitId: number | null;
        user: { username: string } | null;
        details: Record<string, unknown>;
      }>;
    };
    expect(auditBody.total).toBe(3);
    expect(auditBody.logs.map((l) => l.action)).toEqual([
      "visit.delete",
      "visit.delete",
      "visit.update",
    ]);
    expect(auditBody.logs[0]?.user?.username).toBe("admin1");

    const rawAuditRows = await db.select().from(auditLogs);
    expect(rawAuditRows).toHaveLength(3);
  });

  it("regenerates entrance and exit gate codes and immediately invalidates old ones (FR-28)", async () => {
    await seedGateCode(ctx.env, "entrance", "old-entrance-1", true);
    await seedGateCode(ctx.env, "exit", "old-exit-1", true);

    const listRes = await app.request(
      "/api/admin/gate-codes",
      { headers: { Cookie: adminCookie } },
      ctx.env,
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      entrance: { token: string } | null;
      exit: { token: string } | null;
    };
    expect(listBody.entrance?.token).toBe("old-entrance-1");
    expect(listBody.exit?.token).toBe("old-exit-1");

    const regenRes = await app.request(
      "/api/admin/gate-codes/regenerate",
      {
        method: "POST",
        headers: { Cookie: adminCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "entrance" }),
      },
      ctx.env,
    );
    expect(regenRes.status).toBe(201);
    const regenBody = (await regenRes.json()) as {
      gateCode: { token: string; kind: string; isActive: boolean };
    };
    expect(regenBody.gateCode.kind).toBe("entrance");
    expect(regenBody.gateCode.isActive).toBe(true);
    expect(regenBody.gateCode.token).not.toBe("old-entrance-1");

    // Old entrance code stops working at once; new entrance code works.
    const oldCheck = await app.request(
      "/api/public/entrance?code=old-entrance-1",
      {},
      ctx.env,
    );
    expect(oldCheck.status).toBe(404);

    const newCheck = await app.request(
      `/api/public/entrance?code=${encodeURIComponent(regenBody.gateCode.token)}`,
      {},
      ctx.env,
    );
    expect(newCheck.status).toBe(200);

    // Ensure only one active entrance code exists in DB.
    const db = createDb(ctx.env);
    const activeEntranceRows = await db
      .select()
      .from(gateCodes)
      .where(eq(gateCodes.kind, "entrance"));
    expect(activeEntranceRows.filter((r) => r.isActive)).toHaveLength(1);
  });

  it("clears autoClosed only when checkedOutAt changes and handles concurrent races cleanly", async () => {
    const db = createDb(ctx.env);
    const [cashier] = await db
      .select()
      .from(destinations)
      .where(eq(destinations.name, "Cashier"));

    const checkInTime = new Date("2026-11-30T01:00:00.000Z");
    const autoCloseTime = new Date("2026-11-30T09:00:00.000Z");
    const [visit] = await db
      .insert(visits)
      .values({
        checkoutToken: "tok-autoclose-edit",
        fullName: "Auto Closed Visitor",
        contactNumber: "09171234567",
        purpose: "payment",
        entryMethod: "qr",
        checkedInAt: checkInTime,
        checkedOutAt: autoCloseTime,
        checkedOutBy: null,
        autoClosed: true,
      })
      .returning();
    await db.insert(visitDestinations).values({
      visitId: visit!.id,
      destinationId: cashier!.id,
    });

    // Editing another field while keeping checkedOutAt identical preserves autoClosed.
    const keepTimeRes = await app.request(
      `/api/admin/visits/${visit!.id}`,
      {
        method: "PATCH",
        headers: { Cookie: adminCookie, "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: "Auto Closed Corrected",
          contactNumber: "09171234567",
          purpose: "payment",
          destinations: [{ destinationId: cashier!.id }],
          checkedInAt: checkInTime.toISOString(),
          checkedOutAt: autoCloseTime.toISOString(),
        }),
      },
      ctx.env,
    );
    expect(keepTimeRes.status).toBe(200);
    expect(((await keepTimeRes.json()) as { visit: { autoClosed: boolean } }).visit.autoClosed).toBe(
      true,
    );

    // Changing checkedOutAt clears autoClosed and attributes the checkout to the admin.
    const newOutRes = await app.request(
      `/api/admin/visits/${visit!.id}`,
      {
        method: "PATCH",
        headers: { Cookie: adminCookie, "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: "Auto Closed Corrected",
          contactNumber: "09171234567",
          purpose: "payment",
          destinations: [{ destinationId: cashier!.id }],
          checkedInAt: checkInTime.toISOString(),
          checkedOutAt: "2026-11-30T08:00:00.000Z",
        }),
      },
      ctx.env,
    );
    expect(newOutRes.status).toBe(200);
    expect(((await newOutRes.json()) as { visit: { autoClosed: boolean } }).visit.autoClosed).toBe(
      false,
    );
    const [updatedVisit] = await db.select().from(visits).where(eq(visits.id, visit!.id));
    expect(updatedVisit?.autoClosed).toBe(false);
    expect(updatedVisit?.checkedOutBy).toBe(adminId);

    // Concurrent duplicate user and destination creation return 201 + 409 (not 500).
    const concurrentUsers = await Promise.all([
      app.request(
        "/api/admin/users",
        {
          method: "POST",
          headers: { Cookie: adminCookie, "Content-Type": "application/json" },
          body: JSON.stringify({
            fullName: "Race Guard A",
            username: "race_guard",
            role: "guard",
            password: "strong-password-99",
          }),
        },
        ctx.env,
      ),
      app.request(
        "/api/admin/users",
        {
          method: "POST",
          headers: { Cookie: adminCookie, "Content-Type": "application/json" },
          body: JSON.stringify({
            fullName: "Race Guard B",
            username: "race_guard",
            role: "guard",
            password: "strong-password-99",
          }),
        },
        ctx.env,
      ),
    ]);
    expect(concurrentUsers.map((r) => r.status).sort()).toEqual([201, 409]);

    const concurrentCreateDest = await Promise.all([
      app.request(
        "/api/admin/destinations",
        {
          method: "POST",
          headers: { Cookie: adminCookie, "Content-Type": "application/json" },
          body: JSON.stringify({ name: "Audio Visual Room" }),
        },
        ctx.env,
      ),
      app.request(
        "/api/admin/destinations",
        {
          method: "POST",
          headers: { Cookie: adminCookie, "Content-Type": "application/json" },
          body: JSON.stringify({ name: "Audio Visual Room" }),
        },
        ctx.env,
      ),
    ]);
    expect(concurrentCreateDest.map((r) => r.status).sort()).toEqual([201, 409]);

    const [destA] = await db
      .insert(destinations)
      .values({ name: "Room Alpha", isActive: true })
      .returning();
    const [destB] = await db
      .insert(destinations)
      .values({ name: "Room Beta", isActive: true })
      .returning();
    const concurrentRenameDest = await Promise.all([
      app.request(
        `/api/admin/destinations/${destA!.id}`,
        {
          method: "PATCH",
          headers: { Cookie: adminCookie, "Content-Type": "application/json" },
          body: JSON.stringify({ name: "Room Shared" }),
        },
        ctx.env,
      ),
      app.request(
        `/api/admin/destinations/${destB!.id}`,
        {
          method: "PATCH",
          headers: { Cookie: adminCookie, "Content-Type": "application/json" },
          body: JSON.stringify({ name: "Room Shared" }),
        },
        ctx.env,
      ),
    ]);
    expect(concurrentRenameDest.map((r) => r.status).sort()).toEqual([200, 409]);

    // Concurrent child link right before DELETE /visits/:id returns 409 HAS_LINKED_CHILDREN.
    let childInjected = false;
    const raceClient = new Proxy(ctx.client, {
      get(target, prop, receiver) {
        if (prop === "execute") {
          return async (stmt: InStatement | string, args?: InArgs) => {
            const sqlText = typeof stmt === "string" ? stmt : stmt.sql;
            if (sqlText.includes("visit_destinations") && !childInjected) {
              childInjected = true;
              await db.insert(visits).values({
                checkoutToken: "tok-concurrent-child",
                fullName: "Concurrent Child",
                contactNumber: "09171234567",
                purpose: "payment",
                accompaniedByVisitId: visit!.id,
                entryMethod: "manual",
                registeredBy: guardId,
                checkedInAt: checkInTime,
              });
            }
            return typeof stmt === "string" ? target.execute(stmt, args) : target.execute(stmt);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

    const raceDeleteRes = await app.request(
      `/api/admin/visits/${visit!.id}`,
      { method: "DELETE", headers: { Cookie: adminCookie } },
      { ...ctx.env, __TEST_LIBSQL_CLIENT: raceClient },
    );
    expect(raceDeleteRes.status).toBe(409);
    const raceDeleteBody = (await raceDeleteRes.json()) as { code: string };
    expect(raceDeleteBody.code).toBe("HAS_LINKED_CHILDREN");
    const logsAfterRace = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, "visit.delete"));
    expect(logsAfterRace).toHaveLength(0);
  });
});
