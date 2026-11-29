import { and, eq, inArray, isNull } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { createDb, visits } from "../db";
import { enforceRateLimit, parseJsonBody } from "../lib/http";
import {
  checkInSchema,
  exitCheckoutSchema,
  exitPreviewSchema,
  extractFieldErrors,
  rememberedCheckoutSchema,
  rememberedVisitsSchema,
} from "../lib/visit-validation";
import {
  checkOutVisitsWithChildren,
  createVisitRecord,
  findActiveGateCode,
  listActiveDestinations,
  loadRememberedActiveVisits,
  serializePurposes,
  validateAndNormalizeDestinations,
} from "../lib/visits";
import type { AppEnv } from "../types";

export const publicVisitsRoutes = new Hono<AppEnv>();

const INVALID_ENTRANCE_MESSAGE =
  "This entrance code is invalid or no longer active. Please scan the current code at the main entrance or see the guard.";

const INVALID_EXIT_MESSAGE =
  "This exit code is invalid or no longer active. Please scan the current exit code at the gate or see the guard.";

function publicRateLimit(c: Context<AppEnv>, action: string) {
  const clientIp = c.req.header("CF-Connecting-IP") ?? "local";
  return enforceRateLimit(
    c,
    c.env.PUBLIC_RATE_LIMITER,
    `${action}:${clientIp}`,
    "Too many requests. Please wait a moment and try again, or see the guard.",
  );
}

publicVisitsRoutes.get("/entrance", async (c) => {
  const code = c.req.query("code")?.trim();
  if (!code) {
    return c.json({ code: "INVALID_ENTRANCE_CODE", error: INVALID_ENTRANCE_MESSAGE }, 404);
  }

  const db = createDb(c.env.DB);
  const entrance = await findActiveGateCode(db, code, "entrance");
  if (!entrance) {
    return c.json({ code: "INVALID_ENTRANCE_CODE", error: INVALID_ENTRANCE_MESSAGE }, 404);
  }

  const activeDestinations = await listActiveDestinations(db);
  return c.json({
    purposes: serializePurposes(),
    destinations: activeDestinations,
  });
});

publicVisitsRoutes.post("/remembered-visits", async (c) => {
  const limited = await publicRateLimit(c, "remembered");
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
  const entrance = await findActiveGateCode(db, parsed.data.entranceCode, "entrance");
  if (!entrance) {
    return c.json({ code: "INVALID_ENTRANCE_CODE", error: INVALID_ENTRANCE_MESSAGE }, 403);
  }

  const activeVisits = await loadRememberedActiveVisits(db, parsed.data.checkoutTokens);
  return c.json({ activeVisits });
});

publicVisitsRoutes.post("/visits", async (c) => {
  const limited = await publicRateLimit(c, "checkin");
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

  const entrance = await findActiveGateCode(db, input.entranceCode, "entrance");
  if (!entrance) {
    return c.json({ code: "INVALID_ENTRANCE_CODE", error: INVALID_ENTRANCE_MESSAGE }, 403);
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

  const visit = await createVisitRecord(db, {
    fullName: input.fullName,
    contactNumber: input.contactNumber,
    purpose: input.purpose,
    purposeOther: input.purposeOther,
    personVisited: input.personVisited,
    entryMethod: "qr",
    registeredBy: null,
    destinations: normalized.items,
  });

  if (!visit) {
    return c.json({ error: "Unable to save registration." }, 500);
  }

  return c.json({ visit }, 201);
});

publicVisitsRoutes.post("/remembered-visits/checkout", async (c) => {
  const limited = await publicRateLimit(c, "remembered-checkout");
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
  const entrance = await findActiveGateCode(db, parsed.data.entranceCode, "entrance");
  if (!entrance) {
    return c.json({ code: "INVALID_ENTRANCE_CODE", error: INVALID_ENTRANCE_MESSAGE }, 403);
  }

  const [visit] = await db
    .select({
      id: visits.id,
      checkoutToken: visits.checkoutToken,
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

  const result = await checkOutVisitsWithChildren(db, {
    activeVisits: [visit],
    checkedOutBy: null,
  });
  if (!result.ok) {
    return c.json(
      {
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
  });
});

publicVisitsRoutes.post("/exit/preview", async (c) => {
  const limited = await publicRateLimit(c, "exit-preview");
  if (limited) return limited;

  const body = await parseJsonBody(c);
  if (!body.ok) {
    return c.json({ code: "INVALID_JSON", error: "Invalid request body." }, 400);
  }

  const parsed = exitPreviewSchema.safeParse(body.data);
  if (!parsed.success) {
    return c.json(
      {
        code: "VALIDATION_ERROR",
        error: "Invalid exit request.",
        fieldErrors: extractFieldErrors(parsed.error),
      },
      400,
    );
  }

  const db = createDb(c.env.DB);
  const exitCode = await findActiveGateCode(db, parsed.data.exitCode, "exit");
  if (!exitCode) {
    return c.json({ code: "INVALID_EXIT_CODE", error: INVALID_EXIT_MESSAGE }, 404);
  }

  const activeVisits = await loadRememberedActiveVisits(db, parsed.data.checkoutTokens);
  return c.json({ activeVisits });
});

publicVisitsRoutes.post("/exit/checkout", async (c) => {
  const limited = await publicRateLimit(c, "exit-checkout");
  if (limited) return limited;

  const body = await parseJsonBody(c);
  if (!body.ok) {
    return c.json({ code: "INVALID_JSON", error: "Invalid request body." }, 400);
  }

  const parsed = exitCheckoutSchema.safeParse(body.data);
  if (!parsed.success) {
    return c.json(
      {
        code: "VALIDATION_ERROR",
        error: "Select at least one active visit to check out.",
        fieldErrors: extractFieldErrors(parsed.error),
      },
      400,
    );
  }

  const db = createDb(c.env.DB);
  const exitCode = await findActiveGateCode(db, parsed.data.exitCode, "exit");
  if (!exitCode) {
    return c.json({ code: "INVALID_EXIT_CODE", error: INVALID_EXIT_MESSAGE }, 403);
  }

  const uniqueTokens = Array.from(new Set(parsed.data.checkoutTokens));
  const matchingVisits = await db
    .select({
      id: visits.id,
      checkoutToken: visits.checkoutToken,
      fullName: visits.fullName,
      checkedInAt: visits.checkedInAt,
      checkedOutAt: visits.checkedOutAt,
    })
    .from(visits)
    .where(inArray(visits.checkoutToken, uniqueTokens));

  if (matchingVisits.length === 0) {
    return c.json({ error: "No matching visits were found." }, 404);
  }

  const activeVisits = matchingVisits.filter((visit) => visit.checkedOutAt === null);
  if (activeVisits.length === 0) {
    return c.json(
      { code: "ALREADY_CHECKED_OUT", error: "Selected visits have already checked out." },
      409,
    );
  }

  const result = await checkOutVisitsWithChildren(db, {
    activeVisits,
    checkedOutBy: null,
  });
  if (!result.ok) {
    return c.json(
      {
        code: result.reason === "invalid_time" ? "INVALID_TIME" : "ALREADY_CHECKED_OUT",
        error:
          result.reason === "invalid_time"
            ? "Check-out time cannot be earlier than check-in time."
            : "Selected visits have already checked out.",
      },
      409,
    );
  }

  const activeNameByToken = new Map(
    activeVisits.map((visit) => [visit.checkoutToken, visit.fullName ?? "Visitor"]),
  );

  return c.json({
    checkedOutAt: result.checkedOutAt,
    checkedOutTokens: result.checkedOutTokens,
    checkedOutVisitors: result.checkedOutTokens.map((token) => ({
      checkoutToken: token,
      fullName: activeNameByToken.get(token) ?? "Visitor",
    })),
    checkedOutChildCount: result.checkedOutChildIds.length,
  });
});
