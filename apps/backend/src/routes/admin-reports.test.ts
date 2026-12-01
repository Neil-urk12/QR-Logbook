import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { app } from "../app";
import { createDb, destinations, users, visitDestinations, visits } from "../db";
import { hashPassword } from "../lib/password";
import { SESSION_COOKIE_NAME } from "../middleware/auth";
import { createTestDbContext, type TestContext } from "../test/db-harness";

function extractCookiePair(res: Response, name: string): string {
  const setCookie = res.headers.get("set-cookie") ?? "";
  const match = setCookie.match(new RegExp(`${name}=([^;]+)`));
  if (!match?.[1]) throw new Error(`Missing cookie ${name}`);
  return `${name}=${match[1]}`;
}

describe("admin reports & CSV export API (FR-22)", () => {
  let ctx: TestContext;
  let guardId: number;
  let adminCookie: string;
  let guardCookie: string;

  beforeEach(async () => {
    ctx = await createTestDbContext();
    const db = createDb(ctx.env);

    await db.insert(users).values({
      fullName: "Principal Admin",
      username: "admin1",
      passwordHash: await hashPassword("admin-pass-1234"),
      role: "admin",
      isActive: true,
    });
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

  it("blocks unauthenticated and guard requests to report endpoints", async () => {
    for (const path of ["/api/admin/reports", "/api/admin/reports/csv"]) {
      const unauth = await app.request(path, undefined, ctx.env);
      expect(unauth.status).toBe(401);

      const asGuard = await app.request(path, { headers: { Cookie: guardCookie } }, ctx.env);
      expect(asGuard.status).toBe(403);
    }
  });

  it("returns summary breakdowns, respects filters, and includes anonymized visits", async () => {
    const db = createDb(ctx.env);
    const [registrar] = await db
      .select()
      .from(destinations)
      .where(eq(destinations.name, "Registrar"));
    const [cashier] = await db
      .select()
      .from(destinations)
      .where(eq(destinations.name, "Cashier"));

    // 2026-11-10 09:00 UTC+8 = 2026-11-10T01:00:00Z
    const day1In = new Date("2026-11-10T01:00:00.000Z");
    const day1Out = new Date("2026-11-10T09:00:00.000Z");
    // 2026-11-11 10:30 UTC+8 = 2026-11-11T02:30:00Z
    const day2In = new Date("2026-11-11T02:30:00.000Z");
    const day2Out = new Date("2026-11-11T03:15:00.000Z");

    const [autoClosedVisit] = await db
      .insert(visits)
      .values({
        checkoutToken: "rep-tok-1",
        fullName: "Elena Cruz",
        contactNumber: "09171112222",
        purpose: "document_request",
        personVisited: "Ms. Reyes",
        entryMethod: "qr",
        checkedInAt: day1In,
        checkedOutAt: day1Out,
        autoClosed: true,
      })
      .returning();

    const [activeGuardian] = await db
      .insert(visits)
      .values({
        checkoutToken: "rep-tok-2",
        fullName: "Marco Santos",
        contactNumber: "+639171113333",
        purpose: "payment",
        personVisited: "Cashier Desk",
        entryMethod: "manual",
        registeredBy: guardId,
        checkedInAt: day2In,
      })
      .returning();

    const [activeChild] = await db
      .insert(visits)
      .values({
        checkoutToken: "rep-tok-3",
        fullName: "Nico Santos",
        contactNumber: "+639171113333",
        purpose: "payment",
        accompaniedByVisitId: activeGuardian!.id,
        entryMethod: "manual",
        registeredBy: guardId,
        checkedInAt: day2In,
      })
      .returning();

    const [anonymizedVisit] = await db
      .insert(visits)
      .values({
        checkoutToken: "rep-tok-4",
        fullName: "Should Not Leak",
        contactNumber: "09170000000",
        purpose: "enrollment",
        personVisited: "Hidden Person",
        entryMethod: "qr",
        checkedInAt: day1In,
        checkedOutAt: day2Out,
        anonymizedAt: day2Out,
      })
      .returning();

    await db.insert(visitDestinations).values([
      { visitId: autoClosedVisit!.id, destinationId: registrar!.id },
      { visitId: activeGuardian!.id, destinationId: cashier!.id },
      { visitId: activeChild!.id, destinationId: cashier!.id },
      { visitId: anonymizedVisit!.id, destinationId: registrar!.id },
    ]);

    const allRes = await app.request(
      "/api/admin/reports?tzOffsetMinutes=-480",
      { headers: { Cookie: adminCookie } },
      ctx.env,
    );
    expect(allRes.status).toBe(200);
    const allBody = (await allRes.json()) as {
      summary: {
        totalCount: number;
        activeCount: number;
        checkedOutCount: number;
        autoClosedCount: number;
        anonymizedCount: number;
        byDestination: Array<{ name: string; count: number }>;
        byPurpose: Array<{ purpose: string; count: number }>;
      };
      visits: Array<{
        id: number;
        fullName: string;
        isAnonymized: boolean;
        contactNumber: string | null;
        personVisited: string | null;
      }>;
      truncated: boolean;
    };

    expect(allBody.summary.totalCount).toBe(4);
    expect(allBody.summary.activeCount).toBe(2);
    expect(allBody.summary.checkedOutCount).toBe(2);
    expect(allBody.summary.autoClosedCount).toBe(1);
    expect(allBody.summary.anonymizedCount).toBe(1);
    expect(allBody.truncated).toBe(false);
    expect(allBody.summary.byDestination).toEqual([
      { destinationId: cashier!.id, name: "Cashier", count: 2 },
      { destinationId: registrar!.id, name: "Registrar", count: 2 },
    ]);
    expect(allBody.summary.byPurpose).toHaveLength(3);

    const anonRow = allBody.visits.find((v) => v.id === anonymizedVisit!.id);
    expect(anonRow).toMatchObject({
      fullName: "Anonymized visitor",
      isAnonymized: true,
      contactNumber: null,
      personVisited: null,
    });

    // Date range filter for 2026-11-11 in UTC+8 returns only Marco + Nico.
    const day2Res = await app.request(
      "/api/admin/reports?dateFrom=2026-11-11&dateTo=2026-11-11&tzOffsetMinutes=-480",
      { headers: { Cookie: adminCookie } },
      ctx.env,
    );
    expect(day2Res.status).toBe(200);
    const day2Body = (await day2Res.json()) as {
      summary: { totalCount: number; activeCount: number; autoClosedCount: number };
      visits: Array<{ id: number }>;
    };
    expect(day2Body.summary.totalCount).toBe(2);
    expect(day2Body.summary.activeCount).toBe(2);
    expect(day2Body.summary.autoClosedCount).toBe(0);
    expect(day2Body.visits.map((v) => v.id).sort()).toEqual([activeGuardian!.id, activeChild!.id]);

    // Invalid date range returns 400.
    const invalidRes = await app.request(
      "/api/admin/reports?dateFrom=2026-11-15&dateTo=2026-11-10",
      { headers: { Cookie: adminCookie } },
      ctx.env,
    );
    expect(invalidRes.status).toBe(400);
  });

  it("exports filtered visits as CSV with formula-injection escaping and local timestamps", async () => {
    const db = createDb(ctx.env);
    const [registrar] = await db
      .select()
      .from(destinations)
      .where(eq(destinations.name, "Registrar"));
    const [otherDest] = await db
      .select()
      .from(destinations)
      .where(eq(destinations.name, "Other"));

    const checkIn = new Date("2026-11-12T01:15:00.000Z"); // 2026-11-12 09:15 UTC+8
    const checkOut = new Date("2026-11-12T02:45:00.000Z"); // 2026-11-12 10:45 UTC+8

    const [quotedVisitor] = await db
      .insert(visits)
      .values({
        checkoutToken: "csv-tok-1",
        fullName: '=CMD("calc"), Jr.',
        contactNumber: "+639171234567",
        purpose: "other",
        purposeOther: 'Pickup "form", urgent',
        personVisited: "@Admin",
        entryMethod: "qr",
        checkedInAt: checkIn,
        checkedOutAt: checkOut,
      })
      .returning();

    const [anonVisitor] = await db
      .insert(visits)
      .values({
        checkoutToken: "csv-tok-2",
        fullName: null,
        contactNumber: null,
        purpose: "delivery",
        entryMethod: "manual",
        registeredBy: guardId,
        checkedInAt: checkIn,
        checkedOutAt: checkOut,
        autoClosed: true,
        anonymizedAt: checkOut,
      })
      .returning();

    await db.insert(visitDestinations).values([
      { visitId: quotedVisitor!.id, destinationId: registrar!.id },
      { visitId: quotedVisitor!.id, destinationId: otherDest!.id, otherText: "Gym" },
      { visitId: anonVisitor!.id, destinationId: registrar!.id },
    ]);

    const csvRes = await app.request(
      "/api/admin/reports/csv?dateFrom=2026-11-12&dateTo=2026-11-12&tzOffsetMinutes=-480",
      { headers: { Cookie: adminCookie } },
      ctx.env,
    );
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers.get("content-type")).toContain("text/csv");
    expect(csvRes.headers.get("x-report-truncated")).toBeNull();
    expect(csvRes.headers.get("content-disposition")).toContain(
      'filename="visitor-report-2026-11-12_to_2026-11-12.csv"',
    );

    const text = (await csvRes.text()).replace(/^\uFEFF/, "");
    expect(text).toContain(
      "Visit ID,Visitor Name,Contact Number,Purpose,Purpose Details,Destinations,Person Visited,Entry Method,Accompanied By,Check-in,Check-out,Status,Anonymized",
    );
    // Formula prefix is neutralized with leading single quote and quotes/commas are RFC 4180 escaped.
    expect(text).toContain('"\'=CMD(""calc""), Jr."');
    expect(text).toContain("'+639171234567");
    expect(text).toContain('"Pickup ""form"", urgent"');
    expect(text).toContain("'@Admin");
    expect(text).toContain("2026-11-12 09:15,2026-11-12 10:45,Checked out,No");
    expect(text).toContain("Anonymized visitor,,Delivery,,Registrar,,Manual,,2026-11-12 09:15,2026-11-12 10:45,Auto-closed,Yes");
  });
});
