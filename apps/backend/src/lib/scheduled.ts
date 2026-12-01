import { and, eq, inArray, isNotNull, isNull, lt, or } from "drizzle-orm";
import { auditLogs, createDb, settings, visits, type Database } from "../db";
import type { AppBindings } from "../types";
import {
  CLOSING_TIME_KEY,
  DEFAULT_CLOSING_TIME,
  IN_ARRAY_CHUNK_SIZE,
  nowTimestamp,
  SCHOOL_TZ_OFFSET_MINUTES,
} from "./tokens";

export const AUTO_CLOSE_CRON = "*/5 * * * *";
export const ANONYMIZE_CRON = "0 18 * * *";

export function parseClosingTime(raw: string | undefined): {
  hour: number;
  minute: number;
  normalized: string;
} {
  const trimmed = raw?.trim() ?? "";
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(trimmed);
  if (!match) {
    return { hour: 17, minute: 0, normalized: DEFAULT_CLOSING_TIME };
  }
  return { hour: Number(match[1]), minute: Number(match[2]), normalized: trimmed };
}

/**
 * Compute the first closing-time instant >= checkedInAt in the school's local timezone.
 * Visits checked in after that day's closing time stay active until the next day's closing time
 * so FR-16 (exit >= entry) is never violated.
 */
export function computeTargetClosingTime(
  checkedInAt: Date,
  closingHour: number,
  closingMinute: number,
  tzOffsetMinutes = SCHOOL_TZ_OFFSET_MINUTES,
): Date {
  const local = new Date(checkedInAt.getTime() - tzOffsetMinutes * 60_000);
  const year = local.getUTCFullYear();
  const month = local.getUTCMonth();
  const day = local.getUTCDate();

  const sameDayMs =
    Date.UTC(year, month, day, closingHour, closingMinute, 0) + tzOffsetMinutes * 60_000;
  if (checkedInAt.getTime() <= sameDayMs) {
    return new Date(sameDayMs);
  }

  const nextDayMs =
    Date.UTC(year, month, day + 1, closingHour, closingMinute, 0) + tzOffsetMinutes * 60_000;
  return new Date(nextDayMs);
}

/** Return the timestamp one calendar year before `now` in school local time (clamping Feb 29 to Feb 28). */
export function subtractOneYear(
  now: Date,
  tzOffsetMinutes = SCHOOL_TZ_OFFSET_MINUTES,
): Date {
  const local = new Date(now.getTime() - tzOffsetMinutes * 60_000);
  const targetYear = local.getUTCFullYear() - 1;
  const month = local.getUTCMonth();
  const rawDay = local.getUTCDate();
  const day = month === 1 && rawDay === 29 ? 28 : rawDay;
  const cutoffMs =
    Date.UTC(
      targetYear,
      month,
      day,
      local.getUTCHours(),
      local.getUTCMinutes(),
      local.getUTCSeconds(),
    ) +
    tzOffsetMinutes * 60_000;
  return new Date(cutoffMs);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseSnapshotTimestamp(snapshot: Record<string, unknown> | null): Date | null {
  if (!snapshot || typeof snapshot.checkedInAt !== "string") return null;
  const ms = Date.parse(snapshot.checkedInAt);
  return Number.isNaN(ms) ? null : new Date(ms);
}

function scrubSnapshotPii(snapshot: Record<string, unknown>): boolean {
  let changed = false;
  for (const field of ["fullName", "contactNumber", "personVisited"] as const) {
    if (field in snapshot && snapshot[field] !== null) {
      snapshot[field] = null;
      changed = true;
    }
  }
  if (snapshot.isAnonymized !== true) {
    snapshot.isAnonymized = true;
    changed = true;
  }
  return changed;
}

function scrubAuditDetailsJson(
  rawDetails: string,
  options: { visitIsAnonymized: boolean; fallbackCreatedAt: Date; cutoff: Date },
): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawDetails);
  } catch {
    return null;
  }
  if (!isPlainRecord(parsed)) return null;

  const before = isPlainRecord(parsed.before) ? parsed.before : null;
  const after = isPlainRecord(parsed.after) ? parsed.after : null;
  const deleted = isPlainRecord(parsed.deleted) ? parsed.deleted : null;

  if (!options.visitIsAnonymized) {
    const visitCheckIn =
      parseSnapshotTimestamp(deleted) ??
      parseSnapshotTimestamp(after) ??
      parseSnapshotTimestamp(before) ??
      options.fallbackCreatedAt;
    if (visitCheckIn.getTime() >= options.cutoff.getTime()) {
      return null;
    }
  }

  let changed = false;
  for (const snapshot of [before, after, deleted]) {
    if (snapshot && scrubSnapshotPii(snapshot)) {
      changed = true;
    }
  }
  return changed ? JSON.stringify(parsed) : null;
}

/**
 * FR-17: Auto-close active visits whose closing time has passed.
 */
export async function runAutoCloseVisits(
  db: Database,
  now = nowTimestamp(),
): Promise<{ closedCount: number; closingTime?: string }> {
  const activeRows = await db
    .select({
      id: visits.id,
      accompaniedByVisitId: visits.accompaniedByVisitId,
      checkedInAt: visits.checkedInAt,
    })
    .from(visits)
    .where(isNull(visits.checkedOutAt));

  if (activeRows.length === 0) {
    return { closedCount: 0 };
  }

  const [settingRow] = await db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, CLOSING_TIME_KEY))
    .limit(1);

  const { hour, minute, normalized: closingTime } = parseClosingTime(settingRow?.value);
  const nowMs = now.getTime();

  const closeAtByVisitId = new Map<number, Date>();
  for (const row of activeRows) {
    const targetClosing = computeTargetClosingTime(row.checkedInAt, hour, minute);
    if (targetClosing.getTime() <= nowMs) {
      closeAtByVisitId.set(row.id, targetClosing);
    }
  }

  // FR-13 + FR-16: ensure active children linked to an auto-closed guardian also close,
  // never earlier than the child's own check-in time.
  for (const row of activeRows) {
    if (row.accompaniedByVisitId === null || closeAtByVisitId.has(row.id)) continue;
    const guardianCloseAt = closeAtByVisitId.get(row.accompaniedByVisitId);
    if (!guardianCloseAt) continue;

    const childCloseAt =
      row.checkedInAt.getTime() > guardianCloseAt.getTime() ? row.checkedInAt : guardianCloseAt;
    closeAtByVisitId.set(row.id, childCloseAt);
  }

  if (closeAtByVisitId.size === 0) {
    return { closedCount: 0, closingTime };
  }

  const idsByTimestamp = new Map<number, number[]>();
  for (const [visitId, closeAt] of closeAtByVisitId) {
    const ms = closeAt.getTime();
    const bucket = idsByTimestamp.get(ms);
    if (bucket) {
      bucket.push(visitId);
    } else {
      idsByTimestamp.set(ms, [visitId]);
    }
  }

  const statements = [];
  for (const [closeMs, ids] of idsByTimestamp) {
    const closeAt = new Date(closeMs);
    for (let i = 0; i < ids.length; i += IN_ARRAY_CHUNK_SIZE) {
      const chunk = ids.slice(i, i + IN_ARRAY_CHUNK_SIZE);
      statements.push(
        db
          .update(visits)
          .set({
            checkedOutAt: closeAt,
            checkedOutBy: null,
            autoClosed: true,
          })
          .where(and(inArray(visits.id, chunk), isNull(visits.checkedOutAt)))
          .returning({ id: visits.id }),
      );
    }
  }

  const results = await db.batch(
    statements as [typeof statements[number], ...typeof statements],
  );
  const closedCount = results.reduce((sum, rows) => sum + rows.length, 0);

  return { closedCount, closingTime };
}

/**
 * FR-29: Anonymize visits older than one year while preserving records for reports,
 * and scrub retained visitor PII snapshots from matching or deleted audit log entries.
 */
export async function runAnonymizeOldVisits(
  db: Database,
  now = nowTimestamp(),
): Promise<{ anonymizedCount: number; scrubbedAuditCount: number }> {
  const cutoff = subtractOneYear(now);
  const updated = await db
    .update(visits)
    .set({
      fullName: null,
      contactNumber: null,
      personVisited: null,
      anonymizedAt: now,
    })
    .where(and(isNull(visits.anonymizedAt), lt(visits.checkedInAt, cutoff)))
    .returning({ id: visits.id });

  const candidateAuditRows = await db
    .select({
      id: auditLogs.id,
      details: auditLogs.details,
      createdAt: auditLogs.createdAt,
      visitAnonymizedAt: visits.anonymizedAt,
    })
    .from(auditLogs)
    .leftJoin(visits, eq(auditLogs.visitId, visits.id))
    .where(
      and(
        isNotNull(auditLogs.details),
        or(isNull(visits.id), isNotNull(visits.anonymizedAt)),
      ),
    );

  const auditUpdates = [];
  for (const row of candidateAuditRows) {
    if (!row.details) continue;
    const scrubbed = scrubAuditDetailsJson(row.details, {
      visitIsAnonymized: row.visitAnonymizedAt !== null,
      fallbackCreatedAt: row.createdAt,
      cutoff,
    });
    if (scrubbed !== null) {
      auditUpdates.push(
        db.update(auditLogs).set({ details: scrubbed }).where(eq(auditLogs.id, row.id)),
      );
    }
  }

  if (auditUpdates.length > 0) {
    await db.batch(
      auditUpdates as [typeof auditUpdates[number], ...typeof auditUpdates],
    );
  }

  return {
    anonymizedCount: updated.length,
    scrubbedAuditCount: auditUpdates.length,
  };
}

export async function handleScheduledEvent(
  cron: string,
  env: AppBindings,
  now = nowTimestamp(),
): Promise<void> {
  const db = createDb(env);

  if (cron === AUTO_CLOSE_CRON) {
    const result = await runAutoCloseVisits(db, now);
    if (result.closedCount > 0) {
      console.log(
        JSON.stringify({
          message: "scheduled auto-close completed",
          cron,
          ...result,
        }),
      );
    }
    return;
  }

  if (cron === ANONYMIZE_CRON) {
    const result = await runAnonymizeOldVisits(db, now);
    console.log(
      JSON.stringify({
        message: "scheduled anonymization completed",
        cron,
        ...result,
      }),
    );
    return;
  }

  // Fallback for manual local `/__scheduled` triggers that omit a specific cron string.
  const autoCloseResult = await runAutoCloseVisits(db, now);
  const anonymizeResult = await runAnonymizeOldVisits(db, now);
  console.log(
    JSON.stringify({
      message: "scheduled fallback run completed",
      cron,
      autoCloseResult,
      anonymizeResult,
    }),
  );
}
