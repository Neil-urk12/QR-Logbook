import { and, eq, inArray, isNull, notInArray, sql } from "drizzle-orm";
import {
  destinations,
  gateCodes,
  purposes,
  visitDestinations,
  visits,
  type Database,
} from "../db";
import { generateToken, nowTimestamp, OTHER_DESTINATION_NAME, PURPOSE_LABELS } from "./tokens";

export interface NormalizedDestination {
  destinationId: number;
  name: string;
  isOther: boolean;
  otherText: string | null;
}

export function isOtherDestination(name: string): boolean {
  return name.trim().toLowerCase() === OTHER_DESTINATION_NAME.toLowerCase();
}

export function serializePurposes() {
  return purposes.map((value) => ({ value, label: PURPOSE_LABELS[value] }));
}

export async function findActiveGateCode(
  db: Database,
  token: string,
  kind: "entrance" | "exit",
) {
  const [row] = await db
    .select({ id: gateCodes.id })
    .from(gateCodes)
    .where(and(eq(gateCodes.token, token), eq(gateCodes.kind, kind), eq(gateCodes.isActive, true)))
    .limit(1);
  return row ?? null;
}

export async function listActiveDestinations(db: Database) {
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

export async function loadVisitDestinationsMap(db: Database, visitIds: number[]) {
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

export async function validateAndNormalizeDestinations(
  db: Database,
  requested: Array<{ destinationId: number; otherText?: string }>,
): Promise<
  | { ok: true; items: NormalizedDestination[] }
  | { ok: false; fieldErrors: Record<string, string> }
> {
  const requestedIds = requested.map((item) => item.destinationId);
  const matchingDestinations = await db
    .select({ id: destinations.id, name: destinations.name })
    .from(destinations)
    .where(and(inArray(destinations.id, requestedIds), eq(destinations.isActive, true)));

  if (matchingDestinations.length !== requestedIds.length) {
    return {
      ok: false,
      fieldErrors: {
        destinations: "One or more selected destinations are unavailable.",
      },
    };
  }

  const destinationById = new Map(matchingDestinations.map((row) => [row.id, row]));
  const normalized = requested.map((item) => {
    const dest = destinationById.get(item.destinationId)!;
    const isOther = isOtherDestination(dest.name);
    return {
      destinationId: dest.id,
      name: dest.name,
      isOther,
      otherText: isOther ? item.otherText ?? null : null,
    };
  });

  const missingOther = normalized.find(
    (item) => item.isOther && (!item.otherText || item.otherText.length < 2),
  );
  if (missingOther) {
    return {
      ok: false,
      fieldErrors: {
        otherDestinationText: "Specify the other destination.",
      },
    };
  }

  return { ok: true, items: normalized };
}

export async function createVisitRecord(
  db: Database,
  input: {
    fullName: string;
    contactNumber: string;
    purpose: (typeof purposes)[number];
    purposeOther?: string;
    personVisited?: string;
    accompaniedByVisitId?: number | null;
    entryMethod: "qr" | "manual";
    registeredBy: number | null;
    destinations: NormalizedDestination[];
  },
) {
  const checkedInAt = nowTimestamp();
  const checkedInAtSec = Math.floor(checkedInAt.getTime() / 1000);
  const checkoutToken = generateToken(32);
  const purposeOther = input.purpose === "other" ? (input.purposeOther ?? null) : null;
  const personVisited = input.personVisited ?? null;

  let createdId: number | null = null;
  if (typeof input.accompaniedByVisitId === "number") {
    // Atomically verify the guardian visit is still an active adult when linking a child.
    const rows = await db.all<{ id: number }>(sql`
      INSERT INTO visits (
        checkout_token,
        full_name,
        contact_number,
        purpose,
        purpose_other,
        person_visited,
        accompanied_by_visit_id,
        entry_method,
        registered_by,
        checked_in_at
      )
      SELECT
        ${checkoutToken},
        ${input.fullName},
        g.contact_number,
        ${input.purpose},
        ${purposeOther},
        ${personVisited},
        g.id,
        ${input.entryMethod},
        ${input.registeredBy},
        ${checkedInAtSec}
      FROM visits g
      WHERE g.id = ${input.accompaniedByVisitId}
        AND g.checked_out_at IS NULL
        AND g.accompanied_by_visit_id IS NULL
        AND g.contact_number IS NOT NULL
        AND g.contact_number != ''
      RETURNING id
    `);
    createdId = rows[0]?.id ?? null;
  } else {
    const [created] = await db
      .insert(visits)
      .values({
        checkoutToken,
        fullName: input.fullName,
        contactNumber: input.contactNumber,
        purpose: input.purpose,
        purposeOther,
        personVisited,
        accompaniedByVisitId: null,
        entryMethod: input.entryMethod,
        registeredBy: input.registeredBy,
        checkedInAt,
      })
      .returning({ id: visits.id });
    createdId = created?.id ?? null;
  }

  if (createdId === null) return null;

  try {
    await db.insert(visitDestinations).values(
      input.destinations.map((item) => ({
        visitId: createdId,
        destinationId: item.destinationId,
        otherText: item.otherText,
      })),
    );
  } catch (error) {
    // Roll back the parent visit so no destinationless visit remains if linking fails.
    await db.delete(visits).where(eq(visits.id, createdId));
    throw error;
  }

  return {
    id: createdId,
    checkoutToken,
    fullName: input.fullName,
    purpose: input.purpose,
    purposeLabel: PURPOSE_LABELS[input.purpose],
    purposeOther,
    destinations: input.destinations.map((item) => ({
      id: item.destinationId,
      name: item.name,
      otherText: item.otherText,
    })),
    personVisited,
    checkedInAt: checkedInAt.toISOString(),
  };
}

export async function loadRememberedActiveVisits(db: Database, tokens: string[]) {
  const uniqueTokens = Array.from(new Set(tokens));
  if (uniqueTokens.length === 0) return [];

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

  return activeRows
    .sort((a, b) => a.checkedInAt.getTime() - b.checkedInAt.getTime())
    .map((row) => ({
      checkoutToken: row.checkoutToken,
      fullName: row.fullName ?? "Visitor",
      checkedInAt: row.checkedInAt.toISOString(),
      destinations: destMap.get(row.id) ?? [],
    }));
}

export type CheckoutBatchResult =
  | {
      ok: true;
      checkedOutAt: string;
      checkedOutIds: number[];
      checkedOutTokens: string[];
      checkedOutChildIds: number[];
    }
  | { ok: false; reason: "already_checked_out" | "invalid_time" };

export async function checkOutVisitsWithChildren(
  db: Database,
  params: {
    activeVisits: Array<{ id: number; checkoutToken: string; checkedInAt: Date }>;
    checkedOutBy: number | null;
  },
): Promise<CheckoutBatchResult> {
  if (params.activeVisits.length === 0) {
    return { ok: false, reason: "already_checked_out" };
  }

  const now = nowTimestamp();
  const targetIds = params.activeVisits.map((visit) => visit.id);

  // Also check child check-in times so FR-16 holds for linked children as well.
  const activeChildren = await db
    .select({ id: visits.id, checkedInAt: visits.checkedInAt })
    .from(visits)
    .where(and(inArray(visits.accompaniedByVisitId, targetIds), isNull(visits.checkedOutAt)));

  const anyEarlierThanCheckIn = [...params.activeVisits, ...activeChildren].some(
    (row) => now.getTime() < row.checkedInAt.getTime(),
  );
  if (anyEarlierThanCheckIn) {
    return { ok: false, reason: "invalid_time" };
  }

  // Update children only while their parent in targetIds is still active, then close parents.
  const activeParentIds = db
    .select({ id: visits.id })
    .from(visits)
    .where(and(inArray(visits.id, targetIds), isNull(visits.checkedOutAt)));

  const [updatedChildren, updatedParents] = await db.batch([
    db
      .update(visits)
      .set({ checkedOutAt: now, checkedOutBy: params.checkedOutBy })
      .where(
        and(
          inArray(visits.accompaniedByVisitId, activeParentIds),
          notInArray(visits.id, targetIds),
          isNull(visits.checkedOutAt),
        ),
      )
      .returning({ id: visits.id }),
    db
      .update(visits)
      .set({ checkedOutAt: now, checkedOutBy: params.checkedOutBy })
      .where(and(inArray(visits.id, targetIds), isNull(visits.checkedOutAt)))
      .returning({ id: visits.id, checkoutToken: visits.checkoutToken }),
  ]);

  if (!updatedParents || updatedParents.length === 0) {
    return { ok: false, reason: "already_checked_out" };
  }

  return {
    ok: true,
    checkedOutAt: now.toISOString(),
    checkedOutIds: updatedParents.map((row) => row.id),
    checkedOutTokens: updatedParents.map((row) => row.checkoutToken),
    checkedOutChildIds: (updatedChildren ?? []).map((row) => row.id),
  };
}
