import { and, count, desc, eq, gte, inArray, isNull, lt, sql, type SQL } from "drizzle-orm";
import { Hono } from "hono";
import { createDb, destinations, visitDestinations, visits } from "../db";
import { parseJsonBody } from "../lib/http";
import { PURPOSE_LABELS } from "../lib/tokens";
import {
  extractFieldErrors,
  logbookQuerySchema,
  manualCheckInSchema,
  tzOffsetSchema,
} from "../lib/visit-validation";
import {
  checkOutVisitsWithChildren,
  createVisitRecord,
  currentLocalDayBounds,
  displayVisitorName,
  escapeLikePattern,
  listActiveDestinations,
  loadGuardianNamesMap,
  loadStaffUsersMap,
  loadVisitDestinationsMap,
  parseLocalDateBounds,
  serializePurposes,
  validateAndNormalizeDestinations,
} from "../lib/visits";
import { requireAuth, requireRole, requireSameOrigin } from "../middleware/auth";
import type { AppEnv } from "../types";

export const staffRoutes = new Hono<AppEnv>();

staffRoutes.use("*", requireSameOrigin, requireAuth);

staffRoutes.get("/session", (c) => {
  return c.json({ user: c.get("authUser") });
});

staffRoutes.get("/visit-options", async (c) => {
  const db = createDb(c.env.DB);
  const activeDestinations = await listActiveDestinations(db);
  return c.json({
    purposes: serializePurposes(),
    destinations: activeDestinations,
  });
});

staffRoutes.get("/dashboard", async (c) => {
  const parsedTz = tzOffsetSchema.safeParse(c.req.query("tzOffsetMinutes"));
  if (!parsedTz.success) {
    return c.json({ code: "VALIDATION_ERROR", error: "Invalid timezone offset." }, 400);
  }

  const db = createDb(c.env.DB);
  const { start: todayStart, endExclusive: tomorrowStart } = currentLocalDayBounds(parsedTz.data);
  const todayFilter = and(
    gte(visits.checkedInAt, todayStart),
    lt(visits.checkedInAt, tomorrowStart),
  );

  const [todayCountRows, activeCountRows, recentRows, destinationRows, purposeRows] =
    await Promise.all([
      db.select({ total: count() }).from(visits).where(todayFilter),
      db.select({ total: count() }).from(visits).where(isNull(visits.checkedOutAt)),
      db
        .select({
          id: visits.id,
          fullName: visits.fullName,
          purpose: visits.purpose,
          purposeOther: visits.purposeOther,
          entryMethod: visits.entryMethod,
          checkedInAt: visits.checkedInAt,
          checkedOutAt: visits.checkedOutAt,
          autoClosed: visits.autoClosed,
          anonymizedAt: visits.anonymizedAt,
          accompaniedByVisitId: visits.accompaniedByVisitId,
        })
        .from(visits)
        .orderBy(desc(visits.checkedInAt), desc(visits.id))
        .limit(8),
      db
        .select({
          destinationId: destinations.id,
          name: destinations.name,
          count: count(),
        })
        .from(visitDestinations)
        .innerJoin(visits, eq(visitDestinations.visitId, visits.id))
        .innerJoin(destinations, eq(visitDestinations.destinationId, destinations.id))
        .where(todayFilter)
        .groupBy(destinations.id, destinations.name)
        .orderBy(desc(count()), destinations.name),
      db
        .select({
          purpose: visits.purpose,
          count: count(),
        })
        .from(visits)
        .where(todayFilter)
        .groupBy(visits.purpose)
        .orderBy(desc(count())),
    ]);

  const recentIds = recentRows.map((row) => row.id);
  const [destMap, guardianMap] = await Promise.all([
    loadVisitDestinationsMap(db, recentIds),
    loadGuardianNamesMap(
      db,
      recentRows.map((row) => row.accompaniedByVisitId),
    ),
  ]);

  return c.json({
    todayCount: Number(todayCountRows[0]?.total ?? 0),
    activeCount: Number(activeCountRows[0]?.total ?? 0),
    byDestination: destinationRows.map((row) => ({
      destinationId: row.destinationId,
      name: row.name,
      count: Number(row.count),
    })),
    byPurpose: purposeRows.map((row) => ({
      purpose: row.purpose,
      label: PURPOSE_LABELS[row.purpose],
      count: Number(row.count),
    })),
    recentVisits: recentRows.map((row) => ({
      id: row.id,
      fullName: displayVisitorName(row.fullName, row.anonymizedAt),
      isAnonymized: row.anonymizedAt !== null,
      purpose: row.purpose,
      purposeLabel: PURPOSE_LABELS[row.purpose],
      purposeOther: row.purposeOther,
      destinations: destMap.get(row.id) ?? [],
      entryMethod: row.entryMethod,
      checkedInAt: row.checkedInAt.toISOString(),
      checkedOutAt: row.checkedOutAt ? row.checkedOutAt.toISOString() : null,
      autoClosed: row.autoClosed,
      accompaniedByVisitId: row.accompaniedByVisitId,
      guardianName: row.accompaniedByVisitId
        ? (guardianMap.get(row.accompaniedByVisitId) ?? null)
        : null,
    })),
  });
});

staffRoutes.get("/visits/active", async (c) => {
  const db = createDb(c.env.DB);
  const activeRows = await db
    .select({
      id: visits.id,
      fullName: visits.fullName,
      contactNumber: visits.contactNumber,
      purpose: visits.purpose,
      purposeOther: visits.purposeOther,
      personVisited: visits.personVisited,
      accompaniedByVisitId: visits.accompaniedByVisitId,
      entryMethod: visits.entryMethod,
      registeredBy: visits.registeredBy,
      checkedInAt: visits.checkedInAt,
      anonymizedAt: visits.anonymizedAt,
    })
    .from(visits)
    .where(isNull(visits.checkedOutAt))
    .orderBy(desc(visits.checkedInAt), desc(visits.id));

  const visitIds = activeRows.map((row) => row.id);
  const [destMap, staffMap] = await Promise.all([
    loadVisitDestinationsMap(db, visitIds),
    loadStaffUsersMap(
      db,
      activeRows.map((row) => row.registeredBy),
    ),
  ]);

  const guardianNameById = new Map<number, string>();
  const childCountByGuardianId = new Map<number, number>();
  for (const row of activeRows) {
    if (row.accompaniedByVisitId === null) {
      guardianNameById.set(row.id, displayVisitorName(row.fullName, row.anonymizedAt));
    } else {
      childCountByGuardianId.set(
        row.accompaniedByVisitId,
        (childCountByGuardianId.get(row.accompaniedByVisitId) ?? 0) + 1,
      );
    }
  }

  const missingGuardianIds = activeRows
    .map((row) => row.accompaniedByVisitId)
    .filter((id): id is number => id !== null && !guardianNameById.has(id));
  if (missingGuardianIds.length > 0) {
    const fallbackGuardians = await loadGuardianNamesMap(db, missingGuardianIds);
    for (const [id, name] of fallbackGuardians.entries()) {
      guardianNameById.set(id, name);
    }
  }

  return c.json({
    visits: activeRows.map((row) => ({
      id: row.id,
      fullName: displayVisitorName(row.fullName, row.anonymizedAt),
      contactNumber: row.contactNumber ?? "",
      purpose: row.purpose,
      purposeLabel: PURPOSE_LABELS[row.purpose],
      purposeOther: row.purposeOther,
      destinations: destMap.get(row.id) ?? [],
      personVisited: row.personVisited,
      entryMethod: row.entryMethod,
      registeredByName: row.registeredBy ? (staffMap.get(row.registeredBy)?.fullName ?? null) : null,
      checkedInAt: row.checkedInAt.toISOString(),
      accompaniedByVisitId: row.accompaniedByVisitId,
      guardianName: row.accompaniedByVisitId
        ? (guardianNameById.get(row.accompaniedByVisitId) ?? null)
        : null,
      childCount: childCountByGuardianId.get(row.id) ?? 0,
    })),
  });
});

staffRoutes.get("/visits", async (c) => {
  const parsed = logbookQuerySchema.safeParse({
    q: c.req.query("q"),
    dateFrom: c.req.query("dateFrom"),
    dateTo: c.req.query("dateTo"),
    tzOffsetMinutes: c.req.query("tzOffsetMinutes"),
    purpose: c.req.query("purpose"),
    destinationId: c.req.query("destinationId"),
    personVisited: c.req.query("personVisited"),
    autoClosed: c.req.query("autoClosed"),
    page: c.req.query("page"),
    pageSize: c.req.query("pageSize"),
  });

  if (!parsed.success) {
    return c.json(
      {
        code: "VALIDATION_ERROR",
        error: "Invalid logbook filter parameters.",
        fieldErrors: extractFieldErrors(parsed.error),
      },
      400,
    );
  }

  const query = parsed.data;
  const conditions: SQL[] = [];

  if (query.q) {
    const escaped = escapeLikePattern(query.q);
    conditions.push(sql`LOWER(${visits.fullName}) LIKE LOWER(${`%${escaped}%`}) ESCAPE '\\'`);
  }

  if (query.dateFrom) {
    const bounds = parseLocalDateBounds(query.dateFrom, query.tzOffsetMinutes);
    if (!bounds) {
      return c.json(
        {
          code: "VALIDATION_ERROR",
          error: "Invalid start date.",
          fieldErrors: { dateFrom: "Invalid start date." },
        },
        400,
      );
    }
    conditions.push(gte(visits.checkedInAt, bounds.start));
  }

  if (query.dateTo) {
    const bounds = parseLocalDateBounds(query.dateTo, query.tzOffsetMinutes);
    if (!bounds) {
      return c.json(
        {
          code: "VALIDATION_ERROR",
          error: "Invalid end date.",
          fieldErrors: { dateTo: "Invalid end date." },
        },
        400,
      );
    }
    conditions.push(lt(visits.checkedInAt, bounds.endExclusive));
  }

  if (query.purpose) {
    conditions.push(eq(visits.purpose, query.purpose));
  }

  if (query.personVisited) {
    const escaped = escapeLikePattern(query.personVisited);
    conditions.push(sql`LOWER(${visits.personVisited}) LIKE LOWER(${`%${escaped}%`}) ESCAPE '\\'`);
  }

  if (query.autoClosed === "true") {
    conditions.push(eq(visits.autoClosed, true));
  } else if (query.autoClosed === "false") {
    conditions.push(eq(visits.autoClosed, false));
  }

  const db = createDb(c.env.DB);

  if (query.destinationId) {
    conditions.push(
      inArray(
        visits.id,
        db
          .select({ visitId: visitDestinations.visitId })
          .from(visitDestinations)
          .where(eq(visitDestinations.destinationId, query.destinationId)),
      ),
    );
  }

  const whereExpr = conditions.length > 0 ? and(...conditions) : undefined;
  const offset = (query.page - 1) * query.pageSize;

  const [countRows, rows] = await Promise.all([
    db.select({ total: count() }).from(visits).where(whereExpr),
    db
      .select({
        id: visits.id,
        fullName: visits.fullName,
        contactNumber: visits.contactNumber,
        purpose: visits.purpose,
        purposeOther: visits.purposeOther,
        personVisited: visits.personVisited,
        accompaniedByVisitId: visits.accompaniedByVisitId,
        entryMethod: visits.entryMethod,
        checkedInAt: visits.checkedInAt,
        checkedOutAt: visits.checkedOutAt,
        autoClosed: visits.autoClosed,
        anonymizedAt: visits.anonymizedAt,
      })
      .from(visits)
      .where(whereExpr)
      .orderBy(desc(visits.checkedInAt), desc(visits.id))
      .limit(query.pageSize)
      .offset(offset),
  ]);

  const [destMap, guardianMap] = await Promise.all([
    loadVisitDestinationsMap(
      db,
      rows.map((row) => row.id),
    ),
    loadGuardianNamesMap(
      db,
      rows.map((row) => row.accompaniedByVisitId),
    ),
  ]);

  const total = Number(countRows[0]?.total ?? 0);

  return c.json({
    total,
    page: query.page,
    pageSize: query.pageSize,
    visits: rows.map((row) => ({
      id: row.id,
      fullName: displayVisitorName(row.fullName, row.anonymizedAt),
      isAnonymized: row.anonymizedAt !== null,
      contactNumber: row.contactNumber,
      purpose: row.purpose,
      purposeLabel: PURPOSE_LABELS[row.purpose],
      purposeOther: row.purposeOther,
      destinations: destMap.get(row.id) ?? [],
      personVisited: row.personVisited,
      entryMethod: row.entryMethod,
      checkedInAt: row.checkedInAt.toISOString(),
      checkedOutAt: row.checkedOutAt ? row.checkedOutAt.toISOString() : null,
      autoClosed: row.autoClosed,
      accompaniedByVisitId: row.accompaniedByVisitId,
      guardianName: row.accompaniedByVisitId
        ? (guardianMap.get(row.accompaniedByVisitId) ?? null)
        : null,
    })),
  });
});

staffRoutes.get("/visits/:id", async (c) => {
  const visitId = Number(c.req.param("id"));
  if (!Number.isInteger(visitId) || visitId <= 0) {
    return c.json({ code: "INVALID_ID", error: "Invalid visit ID." }, 400);
  }

  const db = createDb(c.env.DB);
  const [visit] = await db.select().from(visits).where(eq(visits.id, visitId)).limit(1);
  if (!visit) {
    return c.json({ error: "Visit not found." }, 404);
  }

  const childRows = await db
    .select({
      id: visits.id,
      fullName: visits.fullName,
      purpose: visits.purpose,
      purposeOther: visits.purposeOther,
      checkedInAt: visits.checkedInAt,
      checkedOutAt: visits.checkedOutAt,
      autoClosed: visits.autoClosed,
      anonymizedAt: visits.anonymizedAt,
    })
    .from(visits)
    .where(eq(visits.accompaniedByVisitId, visit.id))
    .orderBy(visits.checkedInAt, visits.id);

  const [destMap, staffMap, guardianRows] = await Promise.all([
    loadVisitDestinationsMap(db, [visit.id, ...childRows.map((child) => child.id)]),
    loadStaffUsersMap(db, [visit.registeredBy, visit.checkedOutBy]),
    visit.accompaniedByVisitId
      ? db
          .select({
            id: visits.id,
            fullName: visits.fullName,
            checkedInAt: visits.checkedInAt,
            checkedOutAt: visits.checkedOutAt,
            anonymizedAt: visits.anonymizedAt,
          })
          .from(visits)
          .where(eq(visits.id, visit.accompaniedByVisitId))
          .limit(1)
      : Promise.resolve([]),
  ]);

  const guardianRow = guardianRows[0] ?? null;

  return c.json({
    visit: {
      id: visit.id,
      fullName: displayVisitorName(visit.fullName, visit.anonymizedAt),
      isAnonymized: visit.anonymizedAt !== null,
      contactNumber: visit.contactNumber,
      purpose: visit.purpose,
      purposeLabel: PURPOSE_LABELS[visit.purpose],
      purposeOther: visit.purposeOther,
      destinations: destMap.get(visit.id) ?? [],
      personVisited: visit.personVisited,
      entryMethod: visit.entryMethod,
      registeredBy: visit.registeredBy ? (staffMap.get(visit.registeredBy) ?? null) : null,
      checkedInAt: visit.checkedInAt.toISOString(),
      checkedOutAt: visit.checkedOutAt ? visit.checkedOutAt.toISOString() : null,
      checkedOutBy: visit.checkedOutBy ? (staffMap.get(visit.checkedOutBy) ?? null) : null,
      autoClosed: visit.autoClosed,
      anonymizedAt: visit.anonymizedAt ? visit.anonymizedAt.toISOString() : null,
      guardian: guardianRow
        ? {
            id: guardianRow.id,
            fullName: displayVisitorName(guardianRow.fullName, guardianRow.anonymizedAt),
            checkedInAt: guardianRow.checkedInAt.toISOString(),
            checkedOutAt: guardianRow.checkedOutAt ? guardianRow.checkedOutAt.toISOString() : null,
          }
        : null,
      children: childRows.map((child) => ({
        id: child.id,
        fullName: displayVisitorName(child.fullName, child.anonymizedAt),
        isAnonymized: child.anonymizedAt !== null,
        purpose: child.purpose,
        purposeLabel: PURPOSE_LABELS[child.purpose],
        purposeOther: child.purposeOther,
        destinations: destMap.get(child.id) ?? [],
        checkedInAt: child.checkedInAt.toISOString(),
        checkedOutAt: child.checkedOutAt ? child.checkedOutAt.toISOString() : null,
        autoClosed: child.autoClosed,
      })),
    },
  });
});

staffRoutes.post("/visits", async (c) => {
  const body = await parseJsonBody(c);
  if (!body.ok) {
    return c.json({ code: "INVALID_JSON", error: "Invalid request body." }, 400);
  }

  const parsed = manualCheckInSchema.safeParse(body.data);
  if (!parsed.success) {
    return c.json(
      {
        code: "VALIDATION_ERROR",
        error: "Please fix the highlighted fields.",
        fieldErrors: extractFieldErrors(parsed.error),
      },
      400,
    );
  }

  const input = parsed.data;
  const db = createDb(c.env.DB);

  let contactNumber = input.contactNumber?.trim() ?? "";
  let accompaniedByVisitId: number | null = null;

  if (input.isChild) {
    const [guardian] = await db
      .select({
        id: visits.id,
        contactNumber: visits.contactNumber,
        accompaniedByVisitId: visits.accompaniedByVisitId,
        checkedOutAt: visits.checkedOutAt,
      })
      .from(visits)
      .where(eq(visits.id, input.accompaniedByVisitId!))
      .limit(1);

    if (!guardian || guardian.checkedOutAt !== null || guardian.accompaniedByVisitId !== null) {
      return c.json(
        {
          code: "VALIDATION_ERROR",
          error: "Please fix the highlighted fields.",
          fieldErrors: {
            accompaniedByVisitId: "Select an active adult guardian visit.",
          },
        },
        400,
      );
    }

    if (!guardian.contactNumber) {
      return c.json(
        {
          code: "VALIDATION_ERROR",
          error: "The selected guardian visit does not have a contact number.",
          fieldErrors: {
            accompaniedByVisitId: "Selected guardian visit has no contact number.",
          },
        },
        400,
      );
    }

    contactNumber = guardian.contactNumber;
    accompaniedByVisitId = guardian.id;
  }

  const normalized = await validateAndNormalizeDestinations(db, input.destinations);
  if (!normalized.ok) {
    return c.json(
      {
        code: "VALIDATION_ERROR",
        error: "Please fix the highlighted fields.",
        fieldErrors: normalized.fieldErrors,
      },
      400,
    );
  }

  const authUser = c.get("authUser");
  const visit = await createVisitRecord(db, {
    fullName: input.fullName,
    contactNumber,
    purpose: input.purpose,
    purposeOther: input.purposeOther,
    personVisited: input.personVisited,
    accompaniedByVisitId,
    entryMethod: "manual",
    registeredBy: authUser.id,
    destinations: normalized.items,
  });

  if (!visit) {
    if (input.isChild) {
      // Atomic child insert returns null when the guardian closed concurrently.
      return c.json(
        {
          code: "VALIDATION_ERROR",
          error: "Please fix the highlighted fields.",
          fieldErrors: {
            accompaniedByVisitId: "Select an active adult guardian visit.",
          },
        },
        400,
      );
    }
    return c.json({ error: "Unable to save registration." }, 500);
  }

  return c.json({ visit }, 201);
});

staffRoutes.post("/visits/:id/checkout", async (c) => {
  const visitId = Number(c.req.param("id"));
  if (!Number.isInteger(visitId) || visitId <= 0) {
    return c.json({ code: "INVALID_ID", error: "Invalid visit ID." }, 400);
  }

  const db = createDb(c.env.DB);
  const [visit] = await db
    .select({
      id: visits.id,
      checkoutToken: visits.checkoutToken,
      checkedInAt: visits.checkedInAt,
      checkedOutAt: visits.checkedOutAt,
    })
    .from(visits)
    .where(eq(visits.id, visitId))
    .limit(1);

  if (!visit) {
    return c.json({ error: "Visit not found." }, 404);
  }
  if (visit.checkedOutAt !== null) {
    return c.json({ code: "ALREADY_CHECKED_OUT", error: "This visit has already checked out." }, 409);
  }

  const authUser = c.get("authUser");
  const result = await checkOutVisitsWithChildren(db, {
    activeVisits: [visit],
    checkedOutBy: authUser.id,
  });
  if (!result.ok) {
    return c.json(
      {
        code: result.reason === "invalid_time" ? "INVALID_TIME" : "ALREADY_CHECKED_OUT",
        error:
          result.reason === "invalid_time"
            ? "Check-out time cannot be earlier than check-in time."
            : "This visit has already checked out.",
      },
      409,
    );
  }

  return c.json({
    visitId: visit.id,
    checkedOutAt: result.checkedOutAt,
    checkedOutChildIds: result.checkedOutChildIds,
  });
});

export const adminRoutes = new Hono<AppEnv>();

adminRoutes.use("*", requireSameOrigin, requireAuth, requireRole("admin"));

adminRoutes.get("/session", (c) => {
  return c.json({ user: c.get("authUser") });
});
