import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../app";
import { createDb, destinations, sessions, users, visitDestinations, visits } from "../db";
import { hashPassword } from "../lib/password";
import * as visitsLib from "../lib/visits";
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

    const batchResult = await visitsLib.checkOutVisitsWithChildren(db, {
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

    // Verify POST /api/staff/visits returns 400 (not 500) if guardian checks out mid-request.
    const [midRaceGuardian] = await db
      .insert(visits)
      .values({
        checkoutToken: "mid-race-guardian-token",
        fullName: "Mid Race Guardian",
        contactNumber: "09175554433",
        purpose: "payment",
        entryMethod: "manual",
        registeredBy: guardId,
      })
      .returning();

    const originalValidate = visitsLib.validateAndNormalizeDestinations;
    const validateSpy = vi
      .spyOn(visitsLib, "validateAndNormalizeDestinations")
      .mockImplementationOnce(async (targetDb, requested) => {
        await targetDb
          .update(visits)
          .set({ checkedOutAt: new Date(), checkedOutBy: guardId })
          .where(eq(visits.id, midRaceGuardian!.id));
        return originalValidate(targetDb, requested);
      });

    try {
      const concurrentLossRes = await app.request(
        "/api/staff/visits",
        {
          method: "POST",
          headers: { Cookie: guardCookie, "Content-Type": "application/json" },
          body: JSON.stringify({
            isChild: true,
            accompaniedByVisitId: midRaceGuardian!.id,
            fullName: "Lost Race Child",
            purpose: "payment",
            destinations: [{ destinationId: registrar!.id }],
          }),
        },
        ctx.env,
      );
      expect(concurrentLossRes.status).toBe(400);
      const concurrentLossBody = (await concurrentLossRes.json()) as {
        code: string;
        fieldErrors: Record<string, string>;
      };
      expect(concurrentLossBody.code).toBe("VALIDATION_ERROR");
      expect(concurrentLossBody.fieldErrors.accompaniedByVisitId).toBeTruthy();
    } finally {
      validateSpy.mockRestore();
    }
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

  it("supports logbook search, filters, pagination, visit details, and dashboard summary (FR-19 to FR-21)", async () => {
    const unauthLogbook = await app.request("/api/staff/visits", {}, ctx.env);
    expect(unauthLogbook.status).toBe(401);
    const unauthDash = await app.request("/api/staff/dashboard", {}, ctx.env);
    expect(unauthDash.status).toBe(401);

    const db = createDb(ctx.env.DB);
    const [registrar] = await db
      .select()
      .from(destinations)
      .where(eq(destinations.name, "Registrar"));
    const [cashier] = await db
      .select()
      .from(destinations)
      .where(eq(destinations.name, "Cashier"));

    const nowSec = Math.floor(Date.now() / 1000);
    const todayCheckIn = new Date(nowSec * 1000);
    const yesterdayCheckIn = new Date((nowSec - 2 * 86_400) * 1000);

    // Insert a past auto-closed visit, a today active parent + linked child, and an anonymized visit.
    const [pastAutoClosed] = await db
      .insert(visits)
      .values({
        checkoutToken: "tok-past-auto",
        fullName: "Carlos % Reyes",
        contactNumber: "09171110001",
        purpose: "delivery",
        personVisited: "Principal Ana",
        entryMethod: "qr",
        checkedInAt: yesterdayCheckIn,
        checkedOutAt: new Date((nowSec - 2 * 86_400 + 3600) * 1000),
        autoClosed: true,
      })
      .returning();

    const [todayGuardian] = await db
      .insert(visits)
      .values({
        checkoutToken: "tok-today-guardian",
        fullName: "Maria Santos",
        contactNumber: "09171110002",
        purpose: "payment",
        personVisited: "Cashier Office",
        entryMethod: "manual",
        registeredBy: guardId,
        checkedInAt: todayCheckIn,
        checkedOutAt: todayCheckIn,
        checkedOutBy: guardId,
      })
      .returning();

    const [todayChild] = await db
      .insert(visits)
      .values({
        checkoutToken: "tok-today-child",
        fullName: "Lucas Santos",
        contactNumber: "09171110002",
        purpose: "payment",
        accompaniedByVisitId: todayGuardian!.id,
        entryMethod: "manual",
        registeredBy: guardId,
        checkedInAt: todayCheckIn,
      })
      .returning();

    const [anonymizedPast] = await db
      .insert(visits)
      .values({
        checkoutToken: "tok-anon",
        fullName: null,
        contactNumber: null,
        purpose: "enrollment",
        personVisited: null,
        entryMethod: "qr",
        checkedInAt: yesterdayCheckIn,
        checkedOutAt: yesterdayCheckIn,
        anonymizedAt: todayCheckIn,
      })
      .returning();

    await db.insert(visitDestinations).values([
      { visitId: pastAutoClosed!.id, destinationId: registrar!.id },
      { visitId: todayGuardian!.id, destinationId: cashier!.id },
      { visitId: todayChild!.id, destinationId: cashier!.id },
      { visitId: anonymizedPast!.id, destinationId: registrar!.id },
    ]);

    // Filter by literal `%` in visitor name (tests LIKE escaping) and autoClosed=true.
    const percentSearch = await app.request(
      `/api/staff/visits?q=${encodeURIComponent("%")}&autoClosed=true`,
      { headers: { Cookie: guardCookie } },
      ctx.env,
    );
    expect(percentSearch.status).toBe(200);
    const percentBody = (await percentSearch.json()) as {
      total: number;
      visits: Array<{ id: number; fullName: string; autoClosed: boolean }>;
    };
    expect(percentBody.total).toBe(1);
    expect(percentBody.visits[0]?.id).toBe(pastAutoClosed!.id);

    // Filter by destinationId=Cashier, purpose=payment, personVisited=Cashier.
    const filtered = await app.request(
      `/api/staff/visits?destinationId=${cashier!.id}&purpose=payment&personVisited=cashier`,
      { headers: { Cookie: guardCookie } },
      ctx.env,
    );
    expect(filtered.status).toBe(200);
    const filteredBody = (await filtered.json()) as {
      total: number;
      visits: Array<{ id: number }>;
    };
    expect(filteredBody.total).toBe(1);
    expect(filteredBody.visits[0]?.id).toBe(todayGuardian!.id);

    // Filter by today's local date range.
    const offsetMin = -480;
    const localNow = new Date(Date.now() - offsetMin * 60_000);
    const todayStr = localNow.toISOString().slice(0, 10);
    const dateRange = await app.request(
      `/api/staff/visits?dateFrom=${todayStr}&dateTo=${todayStr}&tzOffsetMinutes=${offsetMin}`,
      { headers: { Cookie: guardCookie } },
      ctx.env,
    );
    expect(dateRange.status).toBe(200);
    const dateBody = (await dateRange.json()) as { total: number };
    expect(dateBody.total).toBe(2);

    // Invalid date range returns 400.
    const badRange = await app.request(
      "/api/staff/visits?dateFrom=2026-11-30&dateTo=2026-11-01",
      { headers: { Cookie: guardCookie } },
      ctx.env,
    );
    expect(badRange.status).toBe(400);

    // Anonymized visit renders safely without null name.
    const allVisits = await app.request(
      "/api/staff/visits?pageSize=10",
      { headers: { Cookie: guardCookie } },
      ctx.env,
    );
    const allBody = (await allVisits.json()) as {
      total: number;
      visits: Array<{ id: number; fullName: string; isAnonymized: boolean }>;
    };
    expect(allBody.total).toBe(4);
    expect(allBody.visits.find((v) => v.id === anonymizedPast!.id)?.fullName).toBe(
      "Anonymized visitor",
    );

    // Visit details endpoint returns registrar, checkedOutBy, and linked children (FR-20).
    const detailRes = await app.request(
      `/api/staff/visits/${todayGuardian!.id}`,
      { headers: { Cookie: guardCookie } },
      ctx.env,
    );
    expect(detailRes.status).toBe(200);
    const detailBody = (await detailRes.json()) as {
      visit: {
        registeredBy: { fullName: string } | null;
        checkedOutBy: { fullName: string } | null;
        children: Array<{ id: number; fullName: string }>;
      };
    };
    expect(detailBody.visit.registeredBy?.fullName).toBe("Guard Reyes");
    expect(detailBody.visit.checkedOutBy?.fullName).toBe("Guard Reyes");
    expect(detailBody.visit.children.map((c) => c.id)).toEqual([todayChild!.id]);

    // Child details include guardian reference.
    const childDetailRes = await app.request(
      `/api/staff/visits/${todayChild!.id}`,
      { headers: { Cookie: guardCookie } },
      ctx.env,
    );
    const childDetailBody = (await childDetailRes.json()) as {
      visit: { guardian: { id: number; fullName: string } | null };
    };
    expect(childDetailBody.visit.guardian?.id).toBe(todayGuardian!.id);
    expect(childDetailBody.visit.guardian?.fullName).toBe("Maria Santos");

    // Dashboard summary returns today's count, active count, destination & purpose counts, recent visits (FR-21).
    const dashRes = await app.request(
      `/api/staff/dashboard?tzOffsetMinutes=${offsetMin}`,
      { headers: { Cookie: guardCookie } },
      ctx.env,
    );
    expect(dashRes.status).toBe(200);
    const dashBody = (await dashRes.json()) as {
      todayCount: number;
      activeCount: number;
      byDestination: Array<{ name: string; count: number }>;
      byPurpose: Array<{ purpose: string; count: number }>;
      recentVisits: Array<{ id: number }>;
    };
    expect(dashBody.todayCount).toBe(2);
    expect(dashBody.activeCount).toBe(1);
    expect(dashBody.byDestination).toEqual([{ destinationId: cashier!.id, name: "Cashier", count: 2 }]);
    expect(dashBody.byPurpose).toEqual([{ purpose: "payment", label: "Payment", count: 2 }]);
    expect(dashBody.recentVisits).toHaveLength(4);

    // Pagination (page > 1) returns non-overlapping ordered slices.
    const page1Res = await app.request(
      "/api/staff/visits?page=1&pageSize=2",
      { headers: { Cookie: guardCookie } },
      ctx.env,
    );
    const page2Res = await app.request(
      "/api/staff/visits?page=2&pageSize=2",
      { headers: { Cookie: guardCookie } },
      ctx.env,
    );
    expect(page1Res.status).toBe(200);
    expect(page2Res.status).toBe(200);
    const page1Body = (await page1Res.json()) as {
      total: number;
      page: number;
      pageSize: number;
      visits: Array<{ id: number }>;
    };
    const page2Body = (await page2Res.json()) as {
      total: number;
      page: number;
      pageSize: number;
      visits: Array<{ id: number }>;
    };
    expect(page1Body.total).toBe(4);
    expect(page1Body.page).toBe(1);
    expect(page1Body.visits).toHaveLength(2);
    expect(page2Body.total).toBe(4);
    expect(page2Body.page).toBe(2);
    expect(page2Body.visits).toHaveLength(2);
    const pagedIds = new Set([
      ...page1Body.visits.map((v) => v.id),
      ...page2Body.visits.map((v) => v.id),
    ]);
    expect(pagedIds.size).toBe(4);

    // Visit detail error paths: 401, 400, 404.
    const unauthDetail = await app.request(`/api/staff/visits/${todayGuardian!.id}`, {}, ctx.env);
    expect(unauthDetail.status).toBe(401);

    const invalidDetailId = await app.request(
      "/api/staff/visits/abc",
      { headers: { Cookie: guardCookie } },
      ctx.env,
    );
    expect(invalidDetailId.status).toBe(400);

    const missingDetail = await app.request(
      "/api/staff/visits/99999",
      { headers: { Cookie: guardCookie } },
      ctx.env,
    );
    expect(missingDetail.status).toBe(404);

    // Timezone offset bounds cover UTC+14 (-840) through UTC-12 (+720).
    const utcPlus14Dash = await app.request(
      "/api/staff/dashboard?tzOffsetMinutes=-840",
      { headers: { Cookie: guardCookie } },
      ctx.env,
    );
    expect(utcPlus14Dash.status).toBe(200);

    const invalidTzDash = await app.request(
      "/api/staff/dashboard?tzOffsetMinutes=840",
      { headers: { Cookie: guardCookie } },
      ctx.env,
    );
    expect(invalidTzDash.status).toBe(400);

    const utcPlus13Logbook = await app.request(
      "/api/staff/visits?tzOffsetMinutes=-780",
      { headers: { Cookie: guardCookie } },
      ctx.env,
    );
    expect(utcPlus13Logbook.status).toBe(200);

    const invalidTzLogbook = await app.request(
      "/api/staff/visits?tzOffsetMinutes=780",
      { headers: { Cookie: guardCookie } },
      ctx.env,
    );
    expect(invalidTzLogbook.status).toBe(400);
  });
});
