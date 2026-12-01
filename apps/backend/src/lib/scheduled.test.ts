import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app, runScheduled } from "../app";
import {
  auditLogs,
  createDb,
  destinations,
  settings,
  users,
  visitDestinations,
  visits,
} from "../db";
import { SESSION_COOKIE_NAME } from "../middleware/auth";
import { createTestDbContext, type TestContext } from "../test/db-harness";
import { hashPassword } from "./password";
import {
  ANONYMIZE_CRON,
  AUTO_CLOSE_CRON,
  runAnonymizeOldVisits,
  runAutoCloseVisits,
  subtractOneYear,
} from "./scheduled";
import { CLOSING_TIME_KEY } from "./tokens";

function pht(localIsoWithoutTz: string): Date {
  return new Date(`${localIsoWithoutTz}+08:00`);
}

function extractCookiePair(res: Response, name: string): string {
  const setCookie = res.headers.get("set-cookie") ?? "";
  const match = setCookie.match(new RegExp(`${name}=([^;]+)`));
  if (!match?.[1]) throw new Error(`Missing cookie ${name}`);
  return `${name}=${match[1]}`;
}

describe("scheduled jobs (FR-17 auto-close and FR-29 anonymization)", () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await createTestDbContext();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    await ctx.dispose();
  });

  it("does not close active visits before closing time", async () => {
    const db = createDb(ctx.env);
    await db.insert(visits).values({
      checkoutToken: "tok-before-close",
      fullName: "Maria Santos",
      contactNumber: "09171234567",
      purpose: "payment",
      entryMethod: "qr",
      checkedInAt: pht("2026-12-01T09:15:00"),
    });

    const result = await runAutoCloseVisits(db, pht("2026-12-01T16:59:00"));
    expect(result.closedCount).toBe(0);

    const [visit] = await db.select().from(visits);
    expect(visit?.checkedOutAt).toBeNull();
    expect(visit?.autoClosed).toBe(false);
  });

  it("auto-closes active visits at the configured PHT closing time without affecting already closed visits", async () => {
    const db = createDb(ctx.env);
    const [guard] = await db
      .insert(users)
      .values({
        fullName: "Guard Cruz",
        username: "guard_cruz",
        passwordHash: await hashPassword("guard-pass-123"),
        role: "guard",
        isActive: true,
      })
      .returning();

    await db
      .update(settings)
      .set({ value: "16:30" })
      .where(eq(settings.key, CLOSING_TIME_KEY));

    const manualCheckout = pht("2026-12-01T11:30:00");
    await db.insert(visits).values([
      {
        checkoutToken: "tok-active-1",
        fullName: "Juan Dela Cruz",
        contactNumber: "09171112222",
        purpose: "document_request",
        entryMethod: "qr",
        checkedInAt: pht("2026-12-01T08:45:00"),
      },
      {
        checkoutToken: "tok-already-out",
        fullName: "Ana Reyes",
        contactNumber: "09173334444",
        purpose: "payment",
        entryMethod: "manual",
        registeredBy: guard!.id,
        checkedInAt: pht("2026-12-01T10:00:00"),
        checkedOutAt: manualCheckout,
        checkedOutBy: guard!.id,
        autoClosed: false,
      },
    ]);

    const result = await runAutoCloseVisits(db, pht("2026-12-01T16:34:00"));
    expect(result).toEqual({ closedCount: 1, closingTime: "16:30" });

    const rows = await db.select().from(visits);
    const autoClosed = rows.find((r) => r.checkoutToken === "tok-active-1")!;
    const manual = rows.find((r) => r.checkoutToken === "tok-already-out")!;

    expect(autoClosed.checkedOutAt?.getTime()).toBe(pht("2026-12-01T16:30:00").getTime());
    expect(autoClosed.checkedOutBy).toBeNull();
    expect(autoClosed.autoClosed).toBe(true);

    expect(manual.checkedOutAt?.getTime()).toBe(manualCheckout.getTime());
    expect(manual.checkedOutBy).toBe(guard!.id);
    expect(manual.autoClosed).toBe(false);
  });

  it("keeps late after-hours check-ins active until the next day closing time (FR-16) and closes missed prior-day visits at their own day's closing time", async () => {
    const db = createDb(ctx.env);
    await db.insert(visits).values([
      {
        checkoutToken: "tok-missed-yesterday",
        fullName: "Yesterday Visitor",
        contactNumber: "09170001111",
        purpose: "appointment",
        entryMethod: "qr",
        checkedInAt: pht("2026-11-30T14:00:00"),
      },
      {
        checkoutToken: "tok-late-today",
        fullName: "After Hours Parent",
        contactNumber: "09170002222",
        purpose: "other",
        purposeOther: "Evening pickup",
        entryMethod: "manual",
        checkedInAt: pht("2026-12-01T17:30:00"),
      },
    ]);

    const day1Evening = await runAutoCloseVisits(db, pht("2026-12-01T17:35:00"));
    expect(day1Evening.closedCount).toBe(1);

    const afterDay1 = await db.select().from(visits);
    const yesterday = afterDay1.find((r) => r.checkoutToken === "tok-missed-yesterday")!;
    const lateToday = afterDay1.find((r) => r.checkoutToken === "tok-late-today")!;

    expect(yesterday.checkedOutAt?.getTime()).toBe(pht("2026-11-30T17:00:00").getTime());
    expect(yesterday.autoClosed).toBe(true);
    expect(lateToday.checkedOutAt).toBeNull();
    expect(lateToday.autoClosed).toBe(false);

    // On the following day at 17:00 PHT, the prior-evening check-in is now auto-closed.
    const day2Closing = await runAutoCloseVisits(db, pht("2026-12-02T17:00:00"));
    expect(day2Closing.closedCount).toBe(1);

    const [lateClosed] = await db
      .select()
      .from(visits)
      .where(eq(visits.checkoutToken, "tok-late-today"));
    expect(lateClosed?.checkedOutAt?.getTime()).toBe(pht("2026-12-02T17:00:00").getTime());
    expect(lateClosed?.autoClosed).toBe(true);
  });

  it("auto-closes linked child visits alongside their guardian without violating exit >= entry (FR-13 + FR-16)", async () => {
    const db = createDb(ctx.env);
    const [guardian] = await db
      .insert(visits)
      .values({
        checkoutToken: "tok-guardian",
        fullName: "Guardian Lim",
        contactNumber: "09175556666",
        purpose: "enrollment",
        entryMethod: "manual",
        checkedInAt: pht("2026-12-01T16:50:00"),
      })
      .returning();

    await db.insert(visits).values([
      {
        checkoutToken: "tok-child-before-close",
        fullName: "Child One",
        contactNumber: "09175556666",
        purpose: "enrollment",
        accompaniedByVisitId: guardian!.id,
        entryMethod: "manual",
        checkedInAt: pht("2026-12-01T16:52:00"),
      },
      {
        checkoutToken: "tok-child-after-close",
        fullName: "Child Two",
        contactNumber: "09175556666",
        purpose: "enrollment",
        accompaniedByVisitId: guardian!.id,
        entryMethod: "manual",
        checkedInAt: pht("2026-12-01T17:05:00"),
      },
    ]);

    const result = await runAutoCloseVisits(db, pht("2026-12-01T17:10:00"));
    expect(result.closedCount).toBe(3);

    const rows = await db.select().from(visits);
    const guardianRow = rows.find((r) => r.checkoutToken === "tok-guardian")!;
    const childBefore = rows.find((r) => r.checkoutToken === "tok-child-before-close")!;
    const childAfter = rows.find((r) => r.checkoutToken === "tok-child-after-close")!;

    expect(guardianRow.checkedOutAt?.getTime()).toBe(pht("2026-12-01T17:00:00").getTime());
    expect(childBefore.checkedOutAt?.getTime()).toBe(pht("2026-12-01T17:00:00").getTime());
    expect(childAfter.checkedOutAt?.getTime()).toBe(pht("2026-12-01T17:05:00").getTime());
    expect(childBefore.autoClosed).toBe(true);
    expect(childAfter.autoClosed).toBe(true);
  });

  it("anonymizes visits strictly older than one year while preserving counts in admin reports (FR-29)", async () => {
    const db = createDb(ctx.env);
    await db.insert(users).values({
      fullName: "School Admin",
      username: "admin_rep",
      passwordHash: await hashPassword("admin-pass-1234"),
      role: "admin",
      isActive: true,
    });

    const [registrar] = await db
      .select()
      .from(destinations)
      .where(eq(destinations.name, "Registrar"));

    const now = pht("2026-12-01T02:00:00");
    const preExistingAnonAt = pht("2026-10-01T02:00:00");

    const inserted = await db
      .insert(visits)
      .values([
        {
          checkoutToken: "tok-old-1",
          fullName: "Old Visitor",
          contactNumber: "09178889999",
          purpose: "document_request",
          personVisited: "Ms. Cruz",
          entryMethod: "qr",
          checkedInAt: pht("2025-11-30T09:00:00"),
          checkedOutAt: pht("2025-11-30T17:00:00"),
          autoClosed: true,
        },
        {
          checkoutToken: "tok-boundary",
          fullName: "Exact Boundary Visitor",
          contactNumber: "09170000001",
          purpose: "payment",
          personVisited: "Cashier",
          entryMethod: "qr",
          checkedInAt: pht("2025-12-01T02:00:00"),
          checkedOutAt: pht("2025-12-01T03:00:00"),
        },
        {
          checkoutToken: "tok-recent",
          fullName: "Recent Visitor",
          contactNumber: "09170000002",
          purpose: "delivery",
          personVisited: "Supply Office",
          entryMethod: "qr",
          checkedInAt: pht("2026-11-15T10:00:00"),
          checkedOutAt: pht("2026-11-15T10:30:00"),
        },
        {
          checkoutToken: "tok-already-anon",
          fullName: null,
          contactNumber: null,
          purpose: "appointment",
          personVisited: null,
          entryMethod: "qr",
          checkedInAt: pht("2025-09-01T08:00:00"),
          checkedOutAt: pht("2025-09-01T09:00:00"),
          anonymizedAt: preExistingAnonAt,
        },
      ])
      .returning();

    await db.insert(visitDestinations).values(
      inserted.map((visit) => ({
        visitId: visit.id,
        destinationId: registrar!.id,
      })),
    );

    const result = await runAnonymizeOldVisits(db, now);
    expect(result).toEqual({ anonymizedCount: 1, scrubbedAuditCount: 0 });

    const rows = await db.select().from(visits);
    const oldVisit = rows.find((r) => r.checkoutToken === "tok-old-1")!;
    const boundary = rows.find((r) => r.checkoutToken === "tok-boundary")!;
    const recent = rows.find((r) => r.checkoutToken === "tok-recent")!;
    const alreadyAnon = rows.find((r) => r.checkoutToken === "tok-already-anon")!;

    expect(oldVisit.fullName).toBeNull();
    expect(oldVisit.contactNumber).toBeNull();
    expect(oldVisit.personVisited).toBeNull();
    expect(oldVisit.anonymizedAt?.getTime()).toBe(now.getTime());
    expect(oldVisit.purpose).toBe("document_request");
    expect(oldVisit.autoClosed).toBe(true);

    expect(boundary.fullName).toBe("Exact Boundary Visitor");
    expect(boundary.anonymizedAt).toBeNull();

    expect(recent.fullName).toBe("Recent Visitor");
    expect(recent.anonymizedAt).toBeNull();

    expect(alreadyAnon.anonymizedAt?.getTime()).toBe(preExistingAnonAt.getTime());

    // Confirm anonymized visit still counts in /api/admin/reports
    const loginRes = await app.request(
      "/api/auth/login",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "admin_rep", password: "admin-pass-1234" }),
      },
      ctx.env,
    );
    const cookie = extractCookiePair(loginRes, SESSION_COOKIE_NAME);
    const reportRes = await app.request(
      "/api/admin/reports",
      { headers: { Cookie: cookie } },
      ctx.env,
    );
    expect(reportRes.status).toBe(200);
    const report = (await reportRes.json()) as {
      summary: {
        totalCount: number;
        anonymizedCount: number;
        byDestination: Array<{ name: string; count: number }>;
      };
      visits: Array<{
        id: number;
        fullName: string;
        contactNumber: string | null;
        personVisited: string | null;
        isAnonymized: boolean;
      }>;
    };
    expect(report.summary.totalCount).toBe(4);
    expect(report.summary.anonymizedCount).toBe(2);
    expect(report.summary.byDestination[0]).toMatchObject({ name: "Registrar", count: 4 });
    const reportedOld = report.visits.find((v) => v.id === oldVisit.id);
    expect(reportedOld).toMatchObject({
      fullName: "Anonymized visitor",
      contactNumber: null,
      personVisited: null,
      isAnonymized: true,
    });
  });

  it("clamps Feb 29 to Feb 28 when subtracting one calendar year", () => {
    expect(subtractOneYear(pht("2024-02-29T02:00:00")).getTime()).toBe(
      pht("2023-02-28T02:00:00").getTime(),
    );
  });

  it("dispatches Worker scheduled handler by cron expression", async () => {
    vi.useFakeTimers();
    const db = createDb(ctx.env);

    await db.insert(visits).values([
      {
        checkoutToken: "tok-cron-close",
        fullName: "Today Visitor",
        contactNumber: "09171110000",
        purpose: "payment",
        entryMethod: "qr",
        checkedInAt: pht("2026-12-01T08:00:00"),
      },
      {
        checkoutToken: "tok-cron-anon",
        fullName: "Year Old Visitor",
        contactNumber: "09172220000",
        purpose: "payment",
        personVisited: "Registrar",
        entryMethod: "qr",
        checkedInAt: pht("2025-11-01T08:00:00"),
        checkedOutAt: pht("2025-11-01T09:00:00"),
      },
    ]);

    vi.setSystemTime(pht("2026-12-01T17:05:00"));
    await runScheduled({ cron: AUTO_CLOSE_CRON }, ctx.env);

    const afterAutoClose = await db.select().from(visits);
    expect(afterAutoClose.find((v) => v.checkoutToken === "tok-cron-close")?.autoClosed).toBe(true);
    expect(afterAutoClose.find((v) => v.checkoutToken === "tok-cron-anon")?.anonymizedAt).toBeNull();

    vi.setSystemTime(pht("2026-12-02T02:00:00"));
    await runScheduled({ cron: ANONYMIZE_CRON }, ctx.env);

    const afterAnon = await db.select().from(visits);
    const anonRow = afterAnon.find((v) => v.checkoutToken === "tok-cron-anon")!;
    expect(anonRow.fullName).toBeNull();
    expect(anonRow.contactNumber).toBeNull();
    expect(anonRow.personVisited).toBeNull();
    expect(anonRow.anonymizedAt).not.toBeNull();
  });

  it("scrubs retained visitor PII from audit_logs for anonymized and deleted >1y visits only", async () => {
    const db = createDb(ctx.env);
    const [admin] = await db
      .insert(users)
      .values({
        fullName: "School Admin",
        username: "admin_audit",
        passwordHash: await hashPassword("admin-pass-1234"),
        role: "admin",
        isActive: true,
      })
      .returning();

    const [oldEdited, recentEdited] = await db
      .insert(visits)
      .values([
        {
          checkoutToken: "tok-audit-old",
          fullName: "Old Edited Visitor",
          contactNumber: "09171112222",
          purpose: "payment",
          personVisited: "Cashier",
          entryMethod: "qr",
          checkedInAt: pht("2025-11-10T09:00:00"),
          checkedOutAt: pht("2025-11-10T10:00:00"),
        },
        {
          checkoutToken: "tok-audit-recent",
          fullName: "Recent Edited Visitor",
          contactNumber: "09173334444",
          purpose: "payment",
          personVisited: "Registrar",
          entryMethod: "qr",
          checkedInAt: pht("2026-11-10T09:00:00"),
          checkedOutAt: pht("2026-11-10T10:00:00"),
        },
      ])
      .returning();

    await db.insert(auditLogs).values([
      {
        userId: admin!.id,
        action: "visit.update",
        visitId: oldEdited!.id,
        details: JSON.stringify({
          before: {
            fullName: "Old Before",
            contactNumber: "09170001111",
            personVisited: "Principal",
            checkedInAt: pht("2025-11-10T09:00:00").toISOString(),
          },
          after: {
            fullName: "Old Edited Visitor",
            contactNumber: "09171112222",
            personVisited: "Cashier",
            checkedInAt: pht("2025-11-10T09:00:00").toISOString(),
          },
        }),
        createdAt: pht("2026-11-01T10:00:00"),
      },
      {
        userId: admin!.id,
        action: "visit.delete",
        visitId: 9991,
        details: JSON.stringify({
          deleted: {
            id: 9991,
            fullName: "Old Deleted Visitor",
            personVisited: "Dean",
            checkedInAt: pht("2025-10-01T08:00:00").toISOString(),
            isAnonymized: false,
          },
        }),
        createdAt: pht("2026-06-01T10:00:00"),
      },
      {
        userId: admin!.id,
        action: "visit.update",
        visitId: recentEdited!.id,
        details: JSON.stringify({
          before: {
            fullName: "Recent Before",
            contactNumber: "09175556666",
            personVisited: "Registrar",
            checkedInAt: pht("2026-11-10T09:00:00").toISOString(),
          },
          after: {
            fullName: "Recent Edited Visitor",
            contactNumber: "09173334444",
            personVisited: "Registrar",
            checkedInAt: pht("2026-11-10T09:00:00").toISOString(),
          },
        }),
        createdAt: pht("2026-11-12T10:00:00"),
      },
      {
        userId: admin!.id,
        action: "visit.delete",
        visitId: 9992,
        details: JSON.stringify({
          deleted: {
            id: 9992,
            fullName: "Recent Deleted Visitor",
            personVisited: "Library",
            checkedInAt: pht("2026-10-01T08:00:00").toISOString(),
            isAnonymized: false,
          },
        }),
        createdAt: pht("2026-10-02T10:00:00"),
      },
    ]);

    const now = pht("2026-12-02T02:00:00");
    const firstRun = await runAnonymizeOldVisits(db, now);
    expect(firstRun).toEqual({ anonymizedCount: 1, scrubbedAuditCount: 2 });

    // Second run is idempotent: no additional rows or audit logs modified.
    const secondRun = await runAnonymizeOldVisits(db, now);
    expect(secondRun).toEqual({ anonymizedCount: 0, scrubbedAuditCount: 0 });

    const loginRes = await app.request(
      "/api/auth/login",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "admin_audit", password: "admin-pass-1234" }),
      },
      ctx.env,
    );
    const cookie = extractCookiePair(loginRes, SESSION_COOKIE_NAME);
    const auditRes = await app.request(
      "/api/admin/audit-logs?page=1&pageSize=10",
      { headers: { Cookie: cookie } },
      ctx.env,
    );
    expect(auditRes.status).toBe(200);
    const auditBody = (await auditRes.json()) as {
      logs: Array<{
        visitId: number | null;
        action: string;
        details: Record<string, Record<string, unknown>>;
      }>;
    };

    const oldUpdate = auditBody.logs.find((l) => l.visitId === oldEdited!.id)!;
    expect(oldUpdate.details.before).toMatchObject({
      fullName: null,
      contactNumber: null,
      personVisited: null,
      isAnonymized: true,
    });
    expect(oldUpdate.details.after).toMatchObject({
      fullName: null,
      contactNumber: null,
      personVisited: null,
      isAnonymized: true,
    });

    const oldDelete = auditBody.logs.find((l) => l.visitId === 9991)!;
    expect(oldDelete.details.deleted).toMatchObject({
      id: 9991,
      fullName: null,
      personVisited: null,
      isAnonymized: true,
    });

    const recentUpdate = auditBody.logs.find((l) => l.visitId === recentEdited!.id)!;
    expect(recentUpdate.details.after).toMatchObject({
      fullName: "Recent Edited Visitor",
      contactNumber: "09173334444",
      personVisited: "Registrar",
    });

    const recentDelete = auditBody.logs.find((l) => l.visitId === 9992)!;
    expect(recentDelete.details.deleted).toMatchObject({
      fullName: "Recent Deleted Visitor",
      personVisited: "Library",
      isAnonymized: false,
    });
  });

  it("runs both auto-close and anonymization in fallback branch for unrecognized cron", async () => {
    vi.useFakeTimers();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const db = createDb(ctx.env);

    await db.insert(visits).values([
      {
        checkoutToken: "tok-fallback-close",
        fullName: "Fallback Close",
        contactNumber: "09170001111",
        purpose: "payment",
        entryMethod: "qr",
        checkedInAt: pht("2026-12-01T08:00:00"),
      },
      {
        checkoutToken: "tok-fallback-anon",
        fullName: "Fallback Anon",
        contactNumber: "09170002222",
        purpose: "payment",
        personVisited: "Cashier",
        entryMethod: "qr",
        checkedInAt: pht("2025-11-01T08:00:00"),
        checkedOutAt: pht("2025-11-01T09:00:00"),
      },
    ]);

    vi.setSystemTime(pht("2026-12-01T17:10:00"));
    await runScheduled({ cron: "" }, ctx.env);

    const rows = await db.select().from(visits);
    expect(rows.find((v) => v.checkoutToken === "tok-fallback-close")?.autoClosed).toBe(true);
    expect(rows.find((v) => v.checkoutToken === "tok-fallback-anon")?.anonymizedAt).not.toBeNull();

    expect(logSpy).toHaveBeenCalledOnce();
    const payload = JSON.parse(String(logSpy.mock.calls[0]?.[0])) as {
      message: string;
      autoCloseResult: { closedCount: number };
      anonymizeResult: { anonymizedCount: number };
    };
    expect(payload.message).toBe("scheduled fallback run completed");
    expect(payload.autoCloseResult.closedCount).toBe(1);
    expect(payload.anonymizeResult.anonymizedCount).toBe(1);
  });

  it("logs and rethrows errors inside runScheduled", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const brokenEnv = { ...ctx.env, __TEST_LIBSQL_CLIENT: undefined, TURSO_DATABASE_URL: "" };

    await expect(runScheduled({ cron: AUTO_CLOSE_CRON }, brokenEnv)).rejects.toThrow(
      "Missing TURSO_DATABASE_URL",
    );
    expect(errorSpy).toHaveBeenCalledOnce();
    const payload = JSON.parse(String(errorSpy.mock.calls[0]?.[0])) as {
      message: string;
      cron: string;
      error: string;
    };
    expect(payload.message).toBe("scheduled handler failed");
    expect(payload.cron).toBe(AUTO_CLOSE_CRON);
  });
});
