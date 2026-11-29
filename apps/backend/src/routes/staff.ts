import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { Hono } from "hono";
import { createDb, users, visits } from "../db";
import { parseJsonBody } from "../lib/http";
import { PURPOSE_LABELS } from "../lib/tokens";
import { extractFieldErrors, manualCheckInSchema } from "../lib/visit-validation";
import {
  checkOutVisitsWithChildren,
  createVisitRecord,
  listActiveDestinations,
  loadVisitDestinationsMap,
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
    })
    .from(visits)
    .where(isNull(visits.checkedOutAt))
    .orderBy(desc(visits.checkedInAt), desc(visits.id));

  const visitIds = activeRows.map((row) => row.id);
  const destMap = await loadVisitDestinationsMap(db, visitIds);

  const registrarIds = Array.from(
    new Set(
      activeRows
        .map((row) => row.registeredBy)
        .filter((id): id is number => typeof id === "number"),
    ),
  );
  const registrarNames = new Map<number, string>();
  if (registrarIds.length > 0) {
    const staffUsers = await db
      .select({ id: users.id, fullName: users.fullName })
      .from(users)
      .where(inArray(users.id, registrarIds));
    for (const staff of staffUsers) {
      registrarNames.set(staff.id, staff.fullName);
    }
  }

  const guardianNameById = new Map<number, string>();
  const childCountByGuardianId = new Map<number, number>();
  for (const row of activeRows) {
    if (row.accompaniedByVisitId === null) {
      guardianNameById.set(row.id, row.fullName ?? "Visitor");
    } else {
      childCountByGuardianId.set(
        row.accompaniedByVisitId,
        (childCountByGuardianId.get(row.accompaniedByVisitId) ?? 0) + 1,
      );
    }
  }

  // Fallback in case a child's guardian visit is missing from the active list.
  const missingGuardianIds = Array.from(
    new Set(
      activeRows
        .map((row) => row.accompaniedByVisitId)
        .filter((id): id is number => id !== null && !guardianNameById.has(id)),
    ),
  );
  if (missingGuardianIds.length > 0) {
    const guardians = await db
      .select({ id: visits.id, fullName: visits.fullName })
      .from(visits)
      .where(inArray(visits.id, missingGuardianIds));
    for (const guardian of guardians) {
      guardianNameById.set(guardian.id, guardian.fullName ?? "Visitor");
    }
  }

  return c.json({
    visits: activeRows.map((row) => ({
      id: row.id,
      fullName: row.fullName ?? "Visitor",
      contactNumber: row.contactNumber ?? "",
      purpose: row.purpose,
      purposeLabel: PURPOSE_LABELS[row.purpose],
      purposeOther: row.purposeOther,
      destinations: destMap.get(row.id) ?? [],
      personVisited: row.personVisited,
      entryMethod: row.entryMethod,
      registeredByName: row.registeredBy ? (registrarNames.get(row.registeredBy) ?? null) : null,
      checkedInAt: row.checkedInAt.toISOString(),
      accompaniedByVisitId: row.accompaniedByVisitId,
      guardianName: row.accompaniedByVisitId
        ? (guardianNameById.get(row.accompaniedByVisitId) ?? null)
        : null,
      childCount: childCountByGuardianId.get(row.id) ?? 0,
    })),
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
