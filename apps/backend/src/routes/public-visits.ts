import { and, eq, inArray, isNull } from "drizzle-orm";
import { Hono, type Context } from "hono";
import {
  createDb,
  destinations,
  gateCodes,
  purposes,
  visitDestinations,
  visits,
  type Database,
} from "../db";
import { generateToken, OTHER_DESTINATION_NAME, PURPOSE_LABELS } from "../lib/tokens";
import {
  checkInSchema,
  extractFieldErrors,
  rememberedCheckoutSchema,
  rememberedVisitsSchema,
} from "../lib/visit-validation";

type AppEnv = { Bindings: Env };

function isOtherDestination(name: string): boolean {
  return name.trim().toLowerCase() === OTHER_DESTINATION_NAME.toLowerCase();
}

function serverTimestamp(): Date {
  return new Date(Math.floor(Date.now() / 1000) * 1000);
}

async function checkRateLimit(c: Context<AppEnv>, action: string) {
  const limiter = c.env.PUBLIC_RATE_LIMITER;
  if (!limiter) return null;

  const clientIp = c.req.header("CF-Connecting-IP") ?? "local";
  const outcome = await limiter.limit({ key: `${action}:${clientIp}` });
  if (!outcome.success) {
    return c.json(
      {
        code: "RATE_LIMITED",
        error: "Too many requests. Please wait a moment and try again, or see the guard.",
      },
      429,
    );
  }
  return null;
}

async function findActiveEntranceCode(db: Database, token: string) {
  const [row] = await db
    .select({ id: gateCodes.id })
    .from(gateCodes)
    .where(and(eq(gateCodes.token, token), eq(gateCodes.kind, "entrance"), eq(gateCodes.isActive, true)))
    .limit(1);
  return row ?? null;
}

async function listActiveDestinations(db: Database) {
  const rows = await db
    .select({ id: destinations.id, name: destinations.name })
    .from(destinations)
    .where(eq(destinations.isActive, true));

  return rows
    .map((row) => ({
      id: row.id,
      name: row.name,
      isOther: isOtherDestination(row.name),
    }))
    .sort((a, b) => {
      if (a.isOther !== b.isOther) return a.isOther ? 1 : -1;
      return a.name.localeCompare(b.name);
    });
}

async function loadVisitDestinationsMap(db: Database, visitIds: number[]) {
  const map = new Map<number, Array<{ id: number; name: string; otherText: string | null }>>();
  if (visitIds.length === 0) return map;

  const rows = await db
    .select({
      visitId: visitDestinations.visitId,
      id: destinations.id,
      name: destinations.name,
      otherText: visitDestinations.otherText,
    })
    .from(visitDestinations)
    .innerJoin(destinations, eq(visitDestinations.destinationId, destinations.id))
    .where(inArray(visitDestinations.visitId, visitIds));

  for (const row of rows) {
    const list = map.get(row.visitId) ?? [];
    list.push({ id: row.id, name: row.name, otherText: row.otherText });
    map.set(row.visitId, list);
  }
  return map;
}

async function parseJsonBody(c: Context<AppEnv>): Promise<{ ok: true; data: unknown } | { ok: false }> {
  try {
    return { ok: true, data: await c.req.json() };
  } catch {
    return { ok: false };
  }
}

export const publicVisitsRoutes = new Hono<AppEnv>();

const INVALID_ENTRANCE_MESSAGE =
  "This entrance code is invalid or no longer active. Please scan the current code at the main entrance or see the guard.";

publicVisitsRoutes.get("/entrance", async (c) => {
  const code = c.req.query("code")?.trim();
  if (!code) {
    return c.json({ code: "INVALID_ENTRANCE_CODE", error: INVALID_ENTRANCE_MESSAGE }, 404);
  }

  const db = createDb(c.env.DB);
  const entrance = await findActiveEntranceCode(db, code);
  if (!entrance) {
    return c.json({ code: "INVALID_ENTRANCE_CODE", error: INVALID_ENTRANCE_MESSAGE }, 404);
  }

  const activeDestinations = await listActiveDestinations(db);
  return c.json({
    purposes: purposes.map((value) => ({ value, label: PURPOSE_LABELS[value] })),
    destinations: activeDestinations,
  });
});

publicVisitsRoutes.post("/remembered-visits", async (c) => {
  const limited = await checkRateLimit(c, "remembered");
  if (limited) return limited;

  const body = await parseJsonBody(c);
  if (!body.ok) {
    return c.json({ code: "INVALID_JSON", error: "Invalid request body." }, 400);
  }

  const parsed = rememberedVisitsSchema.safeParse(body.data);
  if (!parsed.success) {
    return c.json(
      {
        code: "VALIDATION_ERROR",
        error: "Invalid remembered visits payload.",
        fieldErrors: extractFieldErrors(parsed.error),
      },
      400,
    );
  }

  const db = createDb(c.env.DB);
  const entrance = await findActiveEntranceCode(db, parsed.data.entranceCode);
  if (!entrance) {
    return c.json({ code: "INVALID_ENTRANCE_CODE", error: INVALID_ENTRANCE_MESSAGE }, 403);
  }

  const uniqueTokens = Array.from(new Set(parsed.data.checkoutTokens));
  if (uniqueTokens.length === 0) {
    return c.json({ activeVisits: [] });
  }

  const activeRows = await db
    .select({
      id: visits.id,
      checkoutToken: visits.checkoutToken,
      fullName: visits.fullName,
      checkedInAt: visits.checkedInAt,
    })
    .from(visits)
    .where(and(inArray(visits.checkoutToken, uniqueTokens), isNull(visits.checkedOutAt)));

  const destMap = await loadVisitDestinationsMap(
    db,
    activeRows.map((row) => row.id),
  );

  return c.json({
    activeVisits: activeRows
      .sort((a, b) => a.checkedInAt.getTime() - b.checkedInAt.getTime())
      .map((row) => ({
        checkoutToken: row.checkoutToken,
        fullName: row.fullName ?? "Visitor",
        checkedInAt: row.checkedInAt.toISOString(),
        destinations: destMap.get(row.id) ?? [],
      })),
  });
});

publicVisitsRoutes.post("/visits", async (c) => {
  const limited = await checkRateLimit(c, "checkin");
  if (limited) return limited;

  const body = await parseJsonBody(c);
  if (!body.ok) {
    return c.json({ code: "INVALID_JSON", error: "Invalid request body." }, 400);
  }

  const parsed = checkInSchema.safeParse(body.data);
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

  const entrance = await findActiveEntranceCode(db, input.entranceCode);
  if (!entrance) {
    return c.json({ code: "INVALID_ENTRANCE_CODE", error: INVALID_ENTRANCE_MESSAGE }, 403);
  }

  const requestedIds = input.destinations.map((item) => item.destinationId);
  const matchingDestinations = await db
    .select({ id: destinations.id, name: destinations.name })
    .from(destinations)
    .where(and(inArray(destinations.id, requestedIds), eq(destinations.isActive, true)));

  if (matchingDestinations.length !== requestedIds.length) {
    return c.json(
      {
        code: "VALIDATION_ERROR",
        error: "Please fix the highlighted fields.",
        fieldErrors: {
          destinations: "One or more selected destinations are unavailable.",
        },
      },
      400,
    );
  }

  const destinationById = new Map(matchingDestinations.map((row) => [row.id, row]));
  const normalizedDestinations = input.destinations.map((item) => {
    const dest = destinationById.get(item.destinationId)!;
    const isOther = isOtherDestination(dest.name);
    return {
      destinationId: dest.id,
      name: dest.name,
      isOther,
      otherText: isOther ? item.otherText ?? null : null,
    };
  });

  const missingOther = normalizedDestinations.find(
    (item) => item.isOther && (!item.otherText || item.otherText.length < 2),
  );
  if (missingOther) {
    return c.json(
      {
        code: "VALIDATION_ERROR",
        error: "Please fix the highlighted fields.",
        fieldErrors: {
          otherDestinationText: "Specify the other destination.",
        },
      },
      400,
    );
  }

  const checkedInAt = serverTimestamp();
  const checkoutToken = generateToken(32);

  const [created] = await db
    .insert(visits)
    .values({
      checkoutToken,
      fullName: input.fullName,
      contactNumber: input.contactNumber,
      purpose: input.purpose,
      purposeOther: input.purpose === "other" ? (input.purposeOther ?? null) : null,
      personVisited: input.personVisited ?? null,
      entryMethod: "qr",
      registeredBy: null,
      checkedInAt,
    })
    .returning();

  if (!created) {
    return c.json({ error: "Unable to save registration." }, 500);
  }

  try {
    await db.insert(visitDestinations).values(
      normalizedDestinations.map((item) => ({
        visitId: created.id,
        destinationId: item.destinationId,
        otherText: item.otherText,
      })),
    );
  } catch (error) {
    // Roll back the parent visit so no destinationless visit remains if linking fails.
    await db.delete(visits).where(eq(visits.id, created.id));
    throw error;
  }

  return c.json(
    {
      visit: {
        id: created.id,
        checkoutToken: created.checkoutToken,
        fullName: created.fullName ?? input.fullName,
        purpose: created.purpose,
        purposeLabel: PURPOSE_LABELS[created.purpose],
        purposeOther: created.purposeOther,
        destinations: normalizedDestinations.map((item) => ({
          id: item.destinationId,
          name: item.name,
          otherText: item.otherText,
        })),
        personVisited: created.personVisited,
        checkedInAt: created.checkedInAt.toISOString(),
      },
    },
    201,
  );
});

publicVisitsRoutes.post("/remembered-visits/checkout", async (c) => {
  const limited = await checkRateLimit(c, "remembered-checkout");
  if (limited) return limited;

  const body = await parseJsonBody(c);
  if (!body.ok) {
    return c.json({ code: "INVALID_JSON", error: "Invalid request body." }, 400);
  }

  const parsed = rememberedCheckoutSchema.safeParse(body.data);
  if (!parsed.success) {
    return c.json(
      {
        code: "VALIDATION_ERROR",
        error: "Invalid check-out payload.",
        fieldErrors: extractFieldErrors(parsed.error),
      },
      400,
    );
  }

  const db = createDb(c.env.DB);
  const entrance = await findActiveEntranceCode(db, parsed.data.entranceCode);
  if (!entrance) {
    return c.json({ code: "INVALID_ENTRANCE_CODE", error: INVALID_ENTRANCE_MESSAGE }, 403);
  }

  const [visit] = await db
    .select({
      id: visits.id,
      checkedInAt: visits.checkedInAt,
      checkedOutAt: visits.checkedOutAt,
    })
    .from(visits)
    .where(eq(visits.checkoutToken, parsed.data.checkoutToken))
    .limit(1);

  if (!visit) {
    return c.json({ error: "Visit not found." }, 404);
  }
  if (visit.checkedOutAt !== null) {
    return c.json({ error: "This visit has already checked out." }, 409);
  }

  const checkedOutAt = serverTimestamp();
  if (checkedOutAt.getTime() < visit.checkedInAt.getTime()) {
    return c.json({ error: "Check-out time cannot be earlier than check-in time." }, 409);
  }

  const [updatedParents] = await db.batch([
    db
      .update(visits)
      .set({ checkedOutAt })
      .where(and(eq(visits.id, visit.id), isNull(visits.checkedOutAt)))
      .returning({ id: visits.id }),
    db
      .update(visits)
      .set({ checkedOutAt })
      .where(and(eq(visits.accompaniedByVisitId, visit.id), isNull(visits.checkedOutAt))),
  ]);

  if (!updatedParents || updatedParents.length === 0) {
    return c.json({ error: "This visit has already checked out." }, 409);
  }

  return c.json({
    visitId: visit.id,
    checkedOutAt: checkedOutAt.toISOString(),
  });
});
