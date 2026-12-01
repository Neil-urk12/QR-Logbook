import { and, count, desc, eq, ne, sql } from "drizzle-orm";
import { Hono } from "hono";
import {
  auditLogs,
  createDb,
  destinations,
  gateCodes,
  sessions,
  settings,
  users,
  visitDestinations,
  visits,
} from "../db";
import {
  adminUpdateVisitSchema,
  auditLogsQuerySchema,
  closingTimeSchema,
  createDestinationSchema,
  createUserSchema,
  regenerateGateCodeSchema,
  updateDestinationSchema,
  updateUserSchema,
} from "../lib/admin-validation";
import { parseJsonBody } from "../lib/http";
import { hashPassword } from "../lib/password";
import { generateToken, nowTimestamp, PURPOSE_LABELS } from "../lib/tokens";
import { extractFieldErrors } from "../lib/visit-validation";
import {
  displayVisitorName,
  isOtherDestination,
  loadStaffUsersMap,
  loadVisitDestinationsMap,
  validateAndNormalizeDestinations,
} from "../lib/visits";
import { requireAuth, requireRole, requireSameOrigin } from "../middleware/auth";
import type { AppEnv } from "../types";
import { adminReportsRoutes } from "./admin-reports";

const CLOSING_TIME_KEY = "closing_time";
const DEFAULT_CLOSING_TIME = "17:00";
const DUPLICATE_DESTINATION_ERROR = {
  code: "DUPLICATE_DESTINATION",
  error: "A destination with this name already exists.",
  fieldErrors: { name: "Destination already exists." },
};
const LINKED_CHILDREN_ERROR = {
  code: "HAS_LINKED_CHILDREN",
  error: "Delete linked child visits before deleting this guardian visit.",
};

function parsePositiveId(raw: string): number | null {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function matchesConstraintError(error: unknown, patterns: string[]): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && !seen.has(current)) {
    seen.add(current);
    const message = current instanceof Error ? current.message : String(current);
    if (patterns.some((pattern) => message.includes(pattern))) return true;
    current = typeof current === "object" && "cause" in current ? current.cause : null;
  }
  return false;
}

function isUniqueConstraintError(error: unknown): boolean {
  return matchesConstraintError(error, ["UNIQUE constraint failed", "SQLITE_CONSTRAINT_UNIQUE"]);
}

function isForeignKeyConstraintError(error: unknown): boolean {
  return matchesConstraintError(error, [
    "FOREIGN KEY constraint failed",
    "SQLITE_CONSTRAINT_FOREIGNKEY",
  ]);
}

function parseAuditDetails(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

export const adminRoutes = new Hono<AppEnv>();

adminRoutes.use("*", requireSameOrigin, requireAuth, requireRole("admin"));

adminRoutes.route("/reports", adminReportsRoutes);

adminRoutes.get("/session", (c) => {
  return c.json({ user: c.get("authUser") });
});

adminRoutes.get("/users", async (c) => {
  const db = createDb(c.env);
  const now = nowTimestamp();
  const rows = await db
    .select({
      id: users.id,
      fullName: users.fullName,
      username: users.username,
      role: users.role,
      isActive: users.isActive,
      lockedUntil: users.lockedUntil,
      createdAt: users.createdAt,
    })
    .from(users)
    .orderBy(users.fullName, users.id);

  return c.json({
    users: rows.map((row) => ({
      id: row.id,
      fullName: row.fullName,
      username: row.username,
      role: row.role,
      isActive: row.isActive,
      isLocked: Boolean(row.lockedUntil && row.lockedUntil.getTime() > now.getTime()),
      createdAt: row.createdAt.toISOString(),
    })),
  });
});

adminRoutes.post("/users", async (c) => {
  const body = await parseJsonBody(c);
  if (!body.ok) {
    return c.json({ code: "INVALID_JSON", error: "Invalid request body." }, 400);
  }

  const parsed = createUserSchema.safeParse(body.data);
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
  const db = createDb(c.env);
  const [existing] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.username, input.username))
    .limit(1);

  if (existing) {
    return c.json(
      {
        code: "DUPLICATE_USERNAME",
        error: "An account with this username already exists.",
        fieldErrors: { username: "Username already exists." },
      },
      409,
    );
  }

  const passwordHash = await hashPassword(input.password);
  try {
    const [created] = await db
      .insert(users)
      .values({
        fullName: input.fullName,
        username: input.username,
        passwordHash,
        role: input.role,
        isActive: true,
      })
      .returning({
        id: users.id,
        fullName: users.fullName,
        username: users.username,
        role: users.role,
        isActive: users.isActive,
        createdAt: users.createdAt,
      });

    return c.json(
      {
        user: {
          ...created!,
          isLocked: false,
          createdAt: created!.createdAt.toISOString(),
        },
      },
      201,
    );
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      return c.json(
        {
          code: "DUPLICATE_USERNAME",
          error: "An account with this username already exists.",
          fieldErrors: { username: "Username already exists." },
        },
        409,
      );
    }
    throw error;
  }
});

adminRoutes.patch("/users/:id", async (c) => {
  const userId = parsePositiveId(c.req.param("id"));
  if (!userId) {
    return c.json({ code: "INVALID_ID", error: "Invalid user ID." }, 400);
  }

  const body = await parseJsonBody(c);
  if (!body.ok) {
    return c.json({ code: "INVALID_JSON", error: "Invalid request body." }, 400);
  }

  const parsed = updateUserSchema.safeParse(body.data);
  if (!parsed.success) {
    return c.json(
      {
        code: "VALIDATION_ERROR",
        error: "Invalid account update.",
        fieldErrors: extractFieldErrors(parsed.error),
      },
      400,
    );
  }

  const authUser = c.get("authUser");
  const input = parsed.data;
  if (userId === authUser.id && input.isActive === false) {
    return c.json(
      { code: "SELF_UPDATE_FORBIDDEN", error: "You cannot deactivate your own account." },
      400,
    );
  }
  if (userId === authUser.id && input.role && input.role !== "admin") {
    return c.json(
      { code: "SELF_UPDATE_FORBIDDEN", error: "You cannot remove your own administrator role." },
      400,
    );
  }

  const db = createDb(c.env);
  const [target] = await db
    .select({
      id: users.id,
      fullName: users.fullName,
      username: users.username,
      role: users.role,
      isActive: users.isActive,
      lockedUntil: users.lockedUntil,
      createdAt: users.createdAt,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  if (!target) {
    return c.json({ error: "Account not found." }, 404);
  }

  const updates: {
    role?: "guard" | "admin";
    isActive?: boolean;
    failedLoginAttempts?: number;
    lockedUntil?: Date | null;
  } = {};
  if (input.role !== undefined) updates.role = input.role;
  if (input.isActive !== undefined) {
    updates.isActive = input.isActive;
    if (input.isActive && !target.isActive) {
      updates.failedLoginAttempts = 0;
      updates.lockedUntil = null;
    }
  }

  if (input.isActive === false) {
    await db.batch([
      db.update(users).set(updates).where(eq(users.id, userId)),
      db.delete(sessions).where(eq(sessions.userId, userId)),
    ]);
  } else {
    await db.update(users).set(updates).where(eq(users.id, userId));
  }

  const [updated] = await db
    .select({
      id: users.id,
      fullName: users.fullName,
      username: users.username,
      role: users.role,
      isActive: users.isActive,
      lockedUntil: users.lockedUntil,
      createdAt: users.createdAt,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  const now = nowTimestamp();
  return c.json({
    user: {
      id: updated!.id,
      fullName: updated!.fullName,
      username: updated!.username,
      role: updated!.role,
      isActive: updated!.isActive,
      isLocked: Boolean(updated!.lockedUntil && updated!.lockedUntil.getTime() > now.getTime()),
      createdAt: updated!.createdAt.toISOString(),
    },
  });
});

adminRoutes.get("/destinations", async (c) => {
  const db = createDb(c.env);
  const rows = await db
    .select({
      id: destinations.id,
      name: destinations.name,
      isActive: destinations.isActive,
    })
    .from(destinations);

  const sorted = rows
    .map((row) => ({
      ...row,
      isOther: isOtherDestination(row.name),
    }))
    .sort((a, b) => {
      if (a.isOther !== b.isOther) return a.isOther ? 1 : -1;
      return a.name.localeCompare(b.name);
    });

  return c.json({ destinations: sorted });
});

adminRoutes.post("/destinations", async (c) => {
  const body = await parseJsonBody(c);
  if (!body.ok) {
    return c.json({ code: "INVALID_JSON", error: "Invalid request body." }, 400);
  }

  const parsed = createDestinationSchema.safeParse(body.data);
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

  const name = parsed.data.name;
  const db = createDb(c.env);
  const [duplicate] = await db
    .select({ id: destinations.id })
    .from(destinations)
    .where(sql`LOWER(${destinations.name}) = LOWER(${name})`)
    .limit(1);

  if (duplicate) {
    return c.json(DUPLICATE_DESTINATION_ERROR, 409);
  }

  try {
    const [created] = await db
      .insert(destinations)
      .values({ name, isActive: true })
      .returning({ id: destinations.id, name: destinations.name, isActive: destinations.isActive });

    return c.json(
      {
        destination: {
          ...created!,
          isOther: isOtherDestination(created!.name),
        },
      },
      201,
    );
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      return c.json(DUPLICATE_DESTINATION_ERROR, 409);
    }
    throw error;
  }
});

adminRoutes.patch("/destinations/:id", async (c) => {
  const destId = parsePositiveId(c.req.param("id"));
  if (!destId) {
    return c.json({ code: "INVALID_ID", error: "Invalid destination ID." }, 400);
  }

  const body = await parseJsonBody(c);
  if (!body.ok) {
    return c.json({ code: "INVALID_JSON", error: "Invalid request body." }, 400);
  }

  const parsed = updateDestinationSchema.safeParse(body.data);
  if (!parsed.success) {
    return c.json(
      {
        code: "VALIDATION_ERROR",
        error: "Invalid destination update.",
        fieldErrors: extractFieldErrors(parsed.error),
      },
      400,
    );
  }

  const db = createDb(c.env);
  const [existing] = await db
    .select({ id: destinations.id, name: destinations.name, isActive: destinations.isActive })
    .from(destinations)
    .where(eq(destinations.id, destId))
    .limit(1);

  if (!existing) {
    return c.json({ error: "Destination not found." }, 404);
  }

  const input = parsed.data;
  if (isOtherDestination(existing.name)) {
    if (
      (input.name !== undefined && !isOtherDestination(input.name)) ||
      input.isActive === false
    ) {
      return c.json(
        {
          code: "PROTECTED_DESTINATION",
          error: 'The "Other" destination cannot be renamed or deactivated.',
        },
        400,
      );
    }
  } else if (input.name !== undefined && isOtherDestination(input.name)) {
    return c.json(
      {
        code: "DUPLICATE_DESTINATION",
        error: 'The "Other" destination name is reserved.',
        fieldErrors: { name: "Destination already exists." },
      },
      409,
    );
  }

  if (input.name !== undefined) {
    const [duplicate] = await db
      .select({ id: destinations.id })
      .from(destinations)
      .where(and(sql`LOWER(${destinations.name}) = LOWER(${input.name})`, ne(destinations.id, destId)))
      .limit(1);

    if (duplicate) {
      return c.json(DUPLICATE_DESTINATION_ERROR, 409);
    }
  }

  try {
    const [updated] = await db
      .update(destinations)
      .set({
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
      })
      .where(eq(destinations.id, destId))
      .returning({ id: destinations.id, name: destinations.name, isActive: destinations.isActive });

    return c.json({
      destination: {
        ...updated!,
        isOther: isOtherDestination(updated!.name),
      },
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      return c.json(DUPLICATE_DESTINATION_ERROR, 409);
    }
    throw error;
  }
});

adminRoutes.get("/settings/closing-time", async (c) => {
  const db = createDb(c.env);
  const [row] = await db
    .select()
    .from(settings)
    .where(eq(settings.key, CLOSING_TIME_KEY))
    .limit(1);

  const staffMap = row?.updatedBy ? await loadStaffUsersMap(db, [row.updatedBy]) : new Map();
  return c.json({
    closingTime: row?.value ?? DEFAULT_CLOSING_TIME,
    updatedAt: row?.updatedAt ? row.updatedAt.toISOString() : null,
    updatedBy: row?.updatedBy ? (staffMap.get(row.updatedBy) ?? null) : null,
  });
});

adminRoutes.put("/settings/closing-time", async (c) => {
  const body = await parseJsonBody(c);
  if (!body.ok) {
    return c.json({ code: "INVALID_JSON", error: "Invalid request body." }, 400);
  }

  const parsed = closingTimeSchema.safeParse(body.data);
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

  const db = createDb(c.env);
  const authUser = c.get("authUser");
  const now = nowTimestamp();

  await db
    .insert(settings)
    .values({
      key: CLOSING_TIME_KEY,
      value: parsed.data.closingTime,
      updatedBy: authUser.id,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: settings.key,
      set: {
        value: parsed.data.closingTime,
        updatedBy: authUser.id,
        updatedAt: now,
      },
    });

  return c.json({
    closingTime: parsed.data.closingTime,
    updatedAt: now.toISOString(),
    updatedBy: {
      id: authUser.id,
      fullName: authUser.fullName,
      username: authUser.username,
    },
  });
});

adminRoutes.patch("/visits/:id", async (c) => {
  const visitId = parsePositiveId(c.req.param("id"));
  if (!visitId) {
    return c.json({ code: "INVALID_ID", error: "Invalid visit ID." }, 400);
  }

  const body = await parseJsonBody(c);
  if (!body.ok) {
    return c.json({ code: "INVALID_JSON", error: "Invalid request body." }, 400);
  }

  const parsed = adminUpdateVisitSchema.safeParse(body.data);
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

  const db = createDb(c.env);
  const [existing] = await db.select().from(visits).where(eq(visits.id, visitId)).limit(1);
  if (!existing) {
    return c.json({ error: "Visit not found." }, 404);
  }
  if (existing.anonymizedAt !== null) {
    return c.json(
      { code: "ANONYMIZED_VISIT", error: "Anonymized visits cannot be edited." },
      409,
    );
  }

  const destMap = await loadVisitDestinationsMap(db, [visitId]);
  const existingDests = destMap.get(visitId) ?? [];
  const allowedInactiveIds = new Set(existingDests.map((dest) => dest.id));

  const input = parsed.data;
  const normalized = await validateAndNormalizeDestinations(
    db,
    input.destinations,
    allowedInactiveIds,
  );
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
  const purposeOther = input.purpose === "other" ? (input.purposeOther ?? null) : null;
  const personVisited = input.personVisited ?? null;

  let nextCheckedOutBy = existing.checkedOutBy;
  let nextAutoClosed = existing.autoClosed;
  if (input.checkedOutDate === null) {
    nextCheckedOutBy = null;
    nextAutoClosed = false;
  } else if (
    existing.checkedOutAt === null ||
    input.checkedOutDate.getTime() !== existing.checkedOutAt.getTime()
  ) {
    nextCheckedOutBy = authUser.id;
    nextAutoClosed = false;
  }

  const beforeSnapshot = {
    fullName: existing.fullName,
    contactNumber: existing.contactNumber,
    purpose: existing.purpose,
    purposeOther: existing.purposeOther,
    personVisited: existing.personVisited,
    destinations: existingDests.map((d) => ({ id: d.id, name: d.name, otherText: d.otherText })),
    checkedInAt: existing.checkedInAt.toISOString(),
    checkedOutAt: existing.checkedOutAt ? existing.checkedOutAt.toISOString() : null,
    autoClosed: existing.autoClosed,
  };

  const afterSnapshot = {
    fullName: input.fullName,
    contactNumber: input.contactNumber,
    purpose: input.purpose,
    purposeOther,
    personVisited,
    destinations: normalized.items.map((d) => ({
      id: d.destinationId,
      name: d.name,
      otherText: d.otherText,
    })),
    checkedInAt: input.checkedInDate.toISOString(),
    checkedOutAt: input.checkedOutDate ? input.checkedOutDate.toISOString() : null,
    autoClosed: nextAutoClosed,
  };

  const now = nowTimestamp();

  await db.batch([
    db
      .update(visits)
      .set({
        fullName: input.fullName,
        contactNumber: input.contactNumber,
        purpose: input.purpose,
        purposeOther,
        personVisited,
        checkedInAt: input.checkedInDate,
        checkedOutAt: input.checkedOutDate,
        checkedOutBy: nextCheckedOutBy,
        autoClosed: nextAutoClosed,
      })
      .where(eq(visits.id, visitId)),
    db.delete(visitDestinations).where(eq(visitDestinations.visitId, visitId)),
    db.insert(visitDestinations).values(
      normalized.items.map((item) => ({
        visitId,
        destinationId: item.destinationId,
        otherText: item.otherText,
      })),
    ),
    db.insert(auditLogs).values({
      userId: authUser.id,
      action: "visit.update",
      visitId,
      details: JSON.stringify({ before: beforeSnapshot, after: afterSnapshot }),
      createdAt: now,
    }),
  ]);

  return c.json({
    visit: {
      id: visitId,
      fullName: input.fullName,
      contactNumber: input.contactNumber,
      purpose: input.purpose,
      purposeLabel: PURPOSE_LABELS[input.purpose],
      purposeOther,
      destinations: afterSnapshot.destinations,
      personVisited,
      checkedInAt: afterSnapshot.checkedInAt,
      checkedOutAt: afterSnapshot.checkedOutAt,
      autoClosed: nextAutoClosed,
    },
  });
});

adminRoutes.delete("/visits/:id", async (c) => {
  const visitId = parsePositiveId(c.req.param("id"));
  if (!visitId) {
    return c.json({ code: "INVALID_ID", error: "Invalid visit ID." }, 400);
  }

  const db = createDb(c.env);
  const [existing] = await db.select().from(visits).where(eq(visits.id, visitId)).limit(1);
  if (!existing) {
    return c.json({ error: "Visit not found." }, 404);
  }

  const [linkedChild] = await db
    .select({ id: visits.id })
    .from(visits)
    .where(eq(visits.accompaniedByVisitId, visitId))
    .limit(1);

  if (linkedChild) {
    return c.json(LINKED_CHILDREN_ERROR, 409);
  }

  const destMap = await loadVisitDestinationsMap(db, [visitId]);
  const existingDests = destMap.get(visitId) ?? [];

  const deletedSnapshot = {
    id: existing.id,
    fullName: displayVisitorName(existing.fullName, existing.anonymizedAt),
    purpose: existing.purpose,
    purposeOther: existing.purposeOther,
    personVisited: existing.personVisited,
    destinations: existingDests.map((d) => ({ id: d.id, name: d.name, otherText: d.otherText })),
    entryMethod: existing.entryMethod,
    checkedInAt: existing.checkedInAt.toISOString(),
    checkedOutAt: existing.checkedOutAt ? existing.checkedOutAt.toISOString() : null,
    autoClosed: existing.autoClosed,
    isAnonymized: existing.anonymizedAt !== null,
  };

  const authUser = c.get("authUser");
  const now = nowTimestamp();

  try {
    await db.batch([
      db.delete(visits).where(eq(visits.id, visitId)),
      db.insert(auditLogs).values({
        userId: authUser.id,
        action: "visit.delete",
        visitId,
        details: JSON.stringify({ deleted: deletedSnapshot }),
        createdAt: now,
      }),
    ]);
  } catch (error) {
    if (isForeignKeyConstraintError(error)) {
      return c.json(LINKED_CHILDREN_ERROR, 409);
    }
    throw error;
  }

  return c.json({ ok: true, deletedVisitId: visitId });
});

adminRoutes.get("/audit-logs", async (c) => {
  const parsed = auditLogsQuerySchema.safeParse({
    page: c.req.query("page"),
    pageSize: c.req.query("pageSize"),
  });

  if (!parsed.success) {
    return c.json(
      {
        code: "VALIDATION_ERROR",
        error: "Invalid audit log query parameters.",
        fieldErrors: extractFieldErrors(parsed.error),
      },
      400,
    );
  }

  const { page, pageSize } = parsed.data;
  const offset = (page - 1) * pageSize;
  const db = createDb(c.env);

  const [countRows, rows] = await Promise.all([
    db.select({ total: count() }).from(auditLogs),
    db
      .select({
        id: auditLogs.id,
        userId: auditLogs.userId,
        action: auditLogs.action,
        visitId: auditLogs.visitId,
        details: auditLogs.details,
        createdAt: auditLogs.createdAt,
      })
      .from(auditLogs)
      .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
      .limit(pageSize)
      .offset(offset),
  ]);

  const staffMap = await loadStaffUsersMap(
    db,
    rows.map((row) => row.userId),
  );

  return c.json({
    total: Number(countRows[0]?.total ?? 0),
    page,
    pageSize,
    logs: rows.map((row) => ({
      id: row.id,
      action: row.action,
      visitId: row.visitId,
      details: parseAuditDetails(row.details),
      createdAt: row.createdAt.toISOString(),
      user: staffMap.get(row.userId) ?? null,
    })),
  });
});

adminRoutes.get("/gate-codes", async (c) => {
  const db = createDb(c.env);
  const rows = await db
    .select({
      id: gateCodes.id,
      kind: gateCodes.kind,
      token: gateCodes.token,
      isActive: gateCodes.isActive,
      createdBy: gateCodes.createdBy,
      createdAt: gateCodes.createdAt,
    })
    .from(gateCodes)
    .orderBy(desc(gateCodes.isActive), desc(gateCodes.createdAt), desc(gateCodes.id))
    .limit(12);

  const staffMap = await loadStaffUsersMap(
    db,
    rows.map((row) => row.createdBy),
  );

  const serialize = (row: (typeof rows)[number]) => ({
    id: row.id,
    kind: row.kind,
    token: row.token,
    isActive: row.isActive,
    createdAt: row.createdAt.toISOString(),
    createdBy: row.createdBy ? (staffMap.get(row.createdBy) ?? null) : null,
  });

  const activeEntrance = rows.find((row) => row.kind === "entrance" && row.isActive);
  const activeExit = rows.find((row) => row.kind === "exit" && row.isActive);

  return c.json({
    entrance: activeEntrance ? serialize(activeEntrance) : null,
    exit: activeExit ? serialize(activeExit) : null,
    history: rows.map(serialize),
  });
});

adminRoutes.post("/gate-codes/regenerate", async (c) => {
  const body = await parseJsonBody(c);
  if (!body.ok) {
    return c.json({ code: "INVALID_JSON", error: "Invalid request body." }, 400);
  }

  const parsed = regenerateGateCodeSchema.safeParse(body.data);
  if (!parsed.success) {
    return c.json(
      {
        code: "VALIDATION_ERROR",
        error: "Invalid gate code request.",
        fieldErrors: extractFieldErrors(parsed.error),
      },
      400,
    );
  }

  const kind = parsed.data.kind;
  const db = createDb(c.env);
  const authUser = c.get("authUser");
  const token = generateToken(24);
  const now = nowTimestamp();

  const [, inserted] = await db.batch([
    db
      .update(gateCodes)
      .set({ isActive: false })
      .where(and(eq(gateCodes.kind, kind), eq(gateCodes.isActive, true))),
    db
      .insert(gateCodes)
      .values({
        kind,
        token,
        isActive: true,
        createdBy: authUser.id,
        createdAt: now,
      })
      .returning({
        id: gateCodes.id,
        kind: gateCodes.kind,
        token: gateCodes.token,
        isActive: gateCodes.isActive,
        createdAt: gateCodes.createdAt,
      }),
  ]);

  const created = inserted[0]!;
  return c.json(
    {
      gateCode: {
        id: created.id,
        kind: created.kind,
        token: created.token,
        isActive: created.isActive,
        createdAt: created.createdAt.toISOString(),
        createdBy: {
          id: authUser.id,
          fullName: authUser.fullName,
          username: authUser.username,
        },
      },
    },
    201,
  );
});
