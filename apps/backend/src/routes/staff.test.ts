import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import app from "../app";
import { createDb, destinations, sessions, users, visits } from "../db";
import { hashPassword } from "../lib/password";
import { checkOutVisitsWithChildren } from "../lib/visits";
import {
  SESSION_COOKIE_NAME,
  SESSION_INACTIVITY_SECONDS,
} from "../middleware/auth";
import { createTestD1Context, type TestContext } from "../test/d1-harness";

function extractCookiePair(res: Response, name: string): string {
  const setCookie = res.headers.get("set-cookie") ?? "";
  const match = setCookie.match(new RegExp(`${name}=([^;]+)`));
  if (!match?.[1]) throw new Error(`Missing cookie ${name}`);
  return `${name}=${match[1]}`;
}

describe("staff active visitors, manual check-in, and guard check-out API", () => {
  let ctx: TestContext;
  let guardId: number;
  let guardCookie: string;

  beforeEach(async () => {
    ctx = await createTestD1Context();
    const db = createDb(ctx.env.DB);
    const [guard] = await db
      .insert(users)
      .values({
        fullName: "Guard Reyes",
        username: "guard_reyes",
        passwordHash: await hashPassword("guard-pass-123"),
        role: "guard",
        isActive: true,
      })
      .returning();
    guardId = guard!.id;

    const loginRes = await app.request(
      "/api/auth/login",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "guard_reyes", password: "guard-pass-123" }),
      },
      ctx.env,
    );
    guardCookie = extractCookiePair(loginRes, SESSION_COOKIE_NAME);
  });

  afterEach(async () => {
    await ctx.dispose();
  });

  it("requires authentication on all staff visit endpoints", async () => {
    const options = await app.request("/api/staff/visit-options", {}, ctx.env);
    expect(options.status).toBe(401);

    const active = await app.request("/api/staff/visits/active", {}, ctx.env);
    expect(active.status).toBe(401);

    const manual = await app.request(
      "/api/staff/visits",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" },
      ctx.env,
    );
    expect(manual.status).toBe(401);

    const checkout = await app.request(
      "/api/staff/visits/1/checkout",
      { method: "POST" },
      ctx.env,
    );
    expect(checkout.status).toBe(401);
  });

  it("allows guards to register an adult manually, register a linked child, view the live list, and check out both", async () => {
    const db = createDb(ctx.env.DB);
    const [registrar] = await db
      .select()
      .from(destinations)
      .where(eq(destinations.name, "Registrar"));
    const [cashier] = await db
      .select()
      .from(destinations)
      .where(eq(destinations.name, "Cashier"));

    const optionsRes = await app.request(
      "/api/staff/visit-options",
      { headers: { Cookie: guardCookie } },
      ctx.env,
    );
    expect(optionsRes.status).toBe(200);
    const optionsBody = (await optionsRes.json()) as {
      purposes: Array<{ value: string }>;
      destinations: Array<{ id: number; name: string }>;
    };
    expect(optionsBody.purposes.length).toBe(6);
    expect(optionsBody.destinations.some((d) => d.name === "Registrar")).toBe(true);

    // Manual adult check-in (FR-09, FR-11).
    const guardianRes = await app.request(
      "/api/staff/visits",
      {
        method: "POST",
        headers: { Cookie: guardCookie, "Content-Type": "application/json" },
        body: JSON.stringify({
          isChild: false,
          fullName: "Lorna Mendoza",
          contactNumber: "09171112233",
          purpose: "enrollment",
          destinations: [{ destinationId: registrar!.id }],
          personVisited: "Registrar Clerk",
        }),
      },
      ctx.env,
    );
    expect(guardianRes.status).toBe(201);
    const guardianBody = (await guardianRes.json()) as { visit: { id: number } };

    // Child check-in linked to guardian (FR-10, FR-11).
    const childRes = await app.request(
      "/api/staff/visits",
      {
        method: "POST",
        headers: { Cookie: guardCookie, "Content-Type": "application/json" },
        body: JSON.stringify({
          isChild: true,
          accompaniedByVisitId: guardianBody.visit.id,
          fullName: "Mateo Mendoza",
          purpose: "enrollment",
          destinations: [{ destinationId: cashier!.id }],
        }),
      },
      ctx.env,
    );
    expect(childRes.status).toBe(201);
    const childBody = (await childRes.json()) as { visit: { id: number } };

    // Verify stored provenance and inherited contact number.
    const [storedGuardian] = await db
      .select()
      .from(visits)
      .where(eq(visits.id, guardianBody.visit.id));
    expect(storedGuardian?.entryMethod).toBe("manual");
    expect(storedGuardian?.registeredBy).toBe(guardId);

    const [storedChild] = await db.select().from(visits).where(eq(visits.id, childBody.visit.id));
    expect(storedChild?.entryMethod).toBe("manual");
    expect(storedChild?.registeredBy).toBe(guardId);
    expect(storedChild?.accompaniedByVisitId).toBe(guardianBody.visit.id);
    expect(storedChild?.contactNumber).toBe("09171112233");

    // Active list includes both, with guardianName on child and childCount on guardian (FR-18).
    const activeRes = await app.request(
      "/api/staff/visits/active",
      { headers: { Cookie: guardCookie } },
      ctx.env,
    );
    expect(activeRes.status).toBe(200);
    const activeBody = (await activeRes.json()) as {
      visits: Array<{
        id: number;
        fullName: string;
        guardianName: string | null;
        childCount: number;
        entryMethod: string;
        registeredByName: string | null;
      }>;
    };
    expect(activeBody.visits).toHaveLength(2);
    const listedGuardian = activeBody.visits.find((v) => v.id === guardianBody.visit.id);
    const listedChild = activeBody.visits.find((v) => v.id === childBody.visit.id);
    expect(listedGuardian?.childCount).toBe(1);
    expect(listedGuardian?.registeredByName).toBe("Guard Reyes");
    expect(listedChild?.guardianName).toBe("Lorna Mendoza");

    // Guard checks out guardian -> also checks out linked child and records checkedOutBy (FR-13, FR-15).
    const checkoutRes = await app.request(
      `/api/staff/visits/${guardianBody.visit.id}/checkout`,
      { method: "POST", headers: { Cookie: guardCookie } },
      ctx.env,
    );
    expect(checkoutRes.status).toBe(200);
    const checkoutBody = (await checkoutRes.json()) as {
      visitId: number;
      checkedOutChildIds: number[];
    };
    expect(checkoutBody.checkedOutChildIds).toEqual([childBody.visit.id]);

    const [closedGuardian] = await db
      .select()
      .from(visits)
      .where(eq(visits.id, guardianBody.visit.id));
    const [closedChild] = await db.select().from(visits).where(eq(visits.id, childBody.visit.id));
    expect(closedGuardian?.checkedOutAt).not.toBeNull();
    expect(closedGuardian?.checkedOutBy).toBe(guardId);
    expect(closedChild?.checkedOutAt).not.toBeNull();
    expect(closedChild?.checkedOutBy).toBe(guardId);

    // Double check-out is rejected (FR-16).
    const secondCheckout = await app.request(
      `/api/staff/visits/${guardianBody.visit.id}/checkout`,
      { method: "POST", headers: { Cookie: guardCookie } },
      ctx.env,
    );
    expect(secondCheckout.status).toBe(409);

    // Active list is now empty.
    const emptyActive = await app.request(
      "/api/staff/visits/active",
      { headers: { Cookie: guardCookie } },
      ctx.env,
    );
    expect((await emptyActive.json()) as { visits: unknown[] }).toEqual({ visits: [] });
  });

  it("rejects linking a child to an inactive, missing, or child visit", async () => {
    const db = createDb(ctx.env.DB);
    const [registrar] = await db
      .select()
      .from(destinations)
      .where(eq(destinations.name, "Registrar"));

    const missingGuardian = await app.request(
      "/api/staff/visits",
      {
        method: "POST",
        headers: { Cookie: guardCookie, "Content-Type": "application/json" },
        body: JSON.stringify({
          isChild: true,
          accompaniedByVisitId: 99999,
          fullName: "Child One",
          purpose: "payment",
          destinations: [{ destinationId: registrar!.id }],
        }),
      },
      ctx.env,
    );
    expect(missingGuardian.status).toBe(400);

    // Create an already checked-out adult visit and try linking a child to it.
    const [closedVisit] = await db
      .insert(visits)
      .values({
        checkoutToken: "closed-guardian-token",
        fullName: "Closed Adult",
        contactNumber: "09170001122",
        purpose: "payment",
        entryMethod: "manual",
        registeredBy: guardId,
        checkedOutAt: new Date(),
        checkedOutBy: guardId,
      })
      .returning();

    const closedGuardianAttempt = await app.request(
      "/api/staff/visits",
      {
        method: "POST",
        headers: { Cookie: guardCookie, "Content-Type": "application/json" },
        body: JSON.stringify({
          isChild: true,
          accompaniedByVisitId: closedVisit!.id,
          fullName: "Child Two",
          purpose: "payment",
          destinations: [{ destinationId: registrar!.id }],
        }),
      },
      ctx.env,
    );
    expect(closedGuardianAttempt.status).toBe(400);

    // Create an active adult + active child visit and try linking another child to the child visit.
    const [activeAdult] = await db
      .insert(visits)
      .values({
        checkoutToken: "active-adult-token",
        fullName: "Active Adult",
        contactNumber: "09170003344",
        purpose: "payment",
        entryMethod: "manual",
        registeredBy: guardId,
      })
      .returning();

    const [activeChild] = await db
      .insert(visits)
      .values({
        checkoutToken: "active-child-token",
        fullName: "Active Child",
        contactNumber: "09170003344",
        purpose: "payment",
        accompaniedByVisitId: activeAdult!.id,
        entryMethod: "manual",
        registeredBy: guardId,
      })
      .returning();

    const childGuardianAttempt = await app.request(
      "/api/staff/visits",
      {
        method: "POST",
        headers: { Cookie: guardCookie, "Content-Type": "application/json" },
        body: JSON.stringify({
          isChild: true,
          accompaniedByVisitId: activeChild!.id,
          fullName: "Grandchild Attempt",
          purpose: "payment",
          destinations: [{ destinationId: registrar!.id }],
        }),
      },
      ctx.env,
    );
    expect(childGuardianAttempt.status).toBe(400);
    const childGuardianBody = (await childGuardianAttempt.json()) as {
      fieldErrors: Record<string, string>;
    };
    expect(childGuardianBody.fieldErrors.accompaniedByVisitId).toBeTruthy();
  });

  it("keeps child linking atomic with guardian check-out and skips child updates for already-closed parents", async () => {
    const db = createDb(ctx.env.DB);
    const [registrar] = await db
      .select()
      .from(destinations)
      .where(eq(destinations.name, "Registrar"));

    const [guardian] = await db
      .insert(visits)
      .values({
        checkoutToken: "race-guardian-token",
        fullName: "Race Guardian",
        contactNumber: "09178889900",
        purpose: "enrollment",
        entryMethod: "manual",
        registeredBy: guardId,
      })
      .returning();

    const [childRes, checkoutRes] = await Promise.all([
      app.request(
        "/api/staff/visits",
        {
          method: "POST",
          headers: { Cookie: guardCookie, "Content-Type": "application/json" },
          body: JSON.stringify({
            isChild: true,
            accompaniedByVisitId: guardian!.id,
            fullName: "Race Child",
            purpose: "enrollment",
            destinations: [{ destinationId: registrar!.id }],
          }),
        },
        ctx.env,
      ),
      app.request(
        `/api/staff/visits/${guardian!.id}/checkout`,
        { method: "POST", headers: { Cookie: guardCookie } },
        ctx.env,
      ),
    ]);

    expect(checkoutRes.status).toBe(200);
    expect([201, 400]).toContain(childRes.status);

    // Regardless of interleaving, no active child may remain linked to the checked-out guardian.
    const linkedChildren = await db
      .select()
      .from(visits)
      .where(eq(visits.accompaniedByVisitId, guardian!.id));
    for (const child of linkedChildren) {
      expect(child.checkedOutAt).not.toBeNull();
    }

    // Directly verify checkOutVisitsWithChildren does not mutate children when the parent is already closed.
    const [closedParent] = await db
      .insert(visits)
      .values({
        checkoutToken: "closed-parent-batch",
        fullName: "Already Closed Parent",
        contactNumber: "09170009988",
        purpose: "payment",
        entryMethod: "manual",
        registeredBy: guardId,
        checkedOutAt: new Date(),
        checkedOutBy: guardId,
      })
      .returning();

    const [unclosedChild] = await db
      .insert(visits)
      .values({
        checkoutToken: "orphan-child-batch",
        fullName: "Unclosed Child",
        contactNumber: "09170009988",
        purpose: "payment",
        accompaniedByVisitId: closedParent!.id,
        entryMethod: "manual",
        registeredBy: guardId,
      })
      .returning();

    const batchResult = await checkOutVisitsWithChildren(db, {
      activeVisits: [
        {
          id: closedParent!.id,
          checkoutToken: closedParent!.checkoutToken,
          checkedInAt: closedParent!.checkedInAt,
        },
      ],
      checkedOutBy: guardId,
    });
    expect(batchResult).toEqual({ ok: false, reason: "already_checked_out" });

    const [childAfter] = await db.select().from(visits).where(eq(visits.id, unclosedChild!.id));
    expect(childAfter?.checkedOutAt).toBeNull();
  });

  it("prevents check-out when check-in time is in the future (FR-16)", async () => {
    const db = createDb(ctx.env.DB);
    const futureCheckIn = new Date(Date.now() + 60_000);
    const [futureVisit] = await db
      .insert(visits)
      .values({
        checkoutToken: "future-visit-token",
        fullName: "Future Visitor",
        contactNumber: "09179998877",
        purpose: "appointment",
        entryMethod: "manual",
        registeredBy: guardId,
        checkedInAt: futureCheckIn,
      })
      .returning();

    const res = await app.request(
      `/api/staff/visits/${futureVisit!.id}/checkout`,
      { method: "POST", headers: { Cookie: guardCookie } },
      ctx.env,
    );
    expect(res.status).toBe(409);
  });

  it("does not extend inactivity timeout on background X-Poll requests", async () => {
    const sessionId = guardCookie.split("=")[1]!;
    const db = createDb(ctx.env.DB);
    const staleExpiry = new Date(
      Math.floor((Date.now() + (SESSION_INACTIVITY_SECONDS - 300) * 1000) / 1000) * 1000,
    );
    await db.update(sessions).set({ expiresAt: staleExpiry }).where(eq(sessions.id, sessionId));

    const pollRes = await app.request(
      "/api/staff/visits/active",
      { headers: { Cookie: guardCookie, "X-Poll": "1" } },
      ctx.env,
    );
    expect(pollRes.status).toBe(200);
    expect(pollRes.headers.get("set-cookie")).toBeNull();

    const [rowAfterPoll] = await db.select().from(sessions).where(eq(sessions.id, sessionId));
    expect(rowAfterPoll!.expiresAt.getTime()).toBe(staleExpiry.getTime());
  });
});
