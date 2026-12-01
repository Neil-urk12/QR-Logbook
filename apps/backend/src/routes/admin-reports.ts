import { count, desc, eq, sql, type SQL } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { createDb, destinations, visitDestinations, visits } from "../db";
import { PURPOSE_LABELS } from "../lib/tokens";
import {
  extractFieldErrors,
  readVisitFilterQuery,
  reportQuerySchema,
  type VisitFilterQuery,
} from "../lib/visit-validation";
import { buildVisitFilterWhere, queryFilteredVisitRows } from "../lib/visits";
import type { AppEnv } from "../types";

export const REPORT_PREVIEW_LIMIT = 500;
export const REPORT_CSV_LIMIT = 5000;

const FORMULA_PREFIX = /^[=+\-@\t\r]/;

function escapeCsvCell(value: string | number | null | undefined): string {
  const raw = value === null || value === undefined ? "" : String(value);
  const safe = FORMULA_PREFIX.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function formatLocalCsvTimestamp(iso: string | null, tzOffsetMinutes: number): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const local = new Date(date.getTime() - tzOffsetMinutes * 60_000);
  const yyyy = local.getUTCFullYear();
  const mm = String(local.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(local.getUTCDate()).padStart(2, "0");
  const hh = String(local.getUTCHours()).padStart(2, "0");
  const min = String(local.getUTCMinutes()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
}

function buildReportFilename(dateFrom?: string, dateTo?: string): string {
  if (dateFrom && dateTo) return `visitor-report-${dateFrom}_to_${dateTo}.csv`;
  if (dateFrom) return `visitor-report-from-${dateFrom}.csv`;
  if (dateTo) return `visitor-report-to-${dateTo}.csv`;
  return "visitor-report-all.csv";
}

function resolveReportRequest(c: Context<AppEnv>):
  | {
      ok: true;
      db: ReturnType<typeof createDb>;
      query: VisitFilterQuery;
      whereExpr: SQL | undefined;
    }
  | { ok: false; response: Response } {
  const parsed = reportQuerySchema.safeParse(readVisitFilterQuery((key) => c.req.query(key)));
  if (!parsed.success) {
    return {
      ok: false,
      response: c.json(
        {
          code: "VALIDATION_ERROR",
          error: "Invalid report filter parameters.",
          fieldErrors: extractFieldErrors(parsed.error),
        },
        400,
      ),
    };
  }

  const db = createDb(c.env);
  const filterResult = buildVisitFilterWhere(db, parsed.data);
  if (!filterResult.ok) {
    return {
      ok: false,
      response: c.json(
        {
          code: "VALIDATION_ERROR",
          error: filterResult.error,
          fieldErrors: { [filterResult.field]: filterResult.error },
        },
        400,
      ),
    };
  }

  return { ok: true, db, query: parsed.data, whereExpr: filterResult.whereExpr };
}

export const adminReportsRoutes = new Hono<AppEnv>();

adminReportsRoutes.get("/", async (c) => {
  const resolved = resolveReportRequest(c);
  if (!resolved.ok) return resolved.response;

  const { db, whereExpr } = resolved;

  const [totalsRows, destinationRows, purposeRows, serializedVisits] = await Promise.all([
    db
      .select({
        totalCount: count(),
        activeCount: sql<number>`COALESCE(SUM(CASE WHEN ${visits.checkedOutAt} IS NULL THEN 1 ELSE 0 END), 0)`,
        autoClosedCount: sql<number>`COALESCE(SUM(CASE WHEN ${eq(visits.autoClosed, true)} THEN 1 ELSE 0 END), 0)`,
        anonymizedCount: sql<number>`COALESCE(SUM(CASE WHEN ${visits.anonymizedAt} IS NOT NULL THEN 1 ELSE 0 END), 0)`,
      })
      .from(visits)
      .where(whereExpr),
    db
      .select({
        destinationId: destinations.id,
        name: destinations.name,
        count: count(),
      })
      .from(visitDestinations)
      .innerJoin(visits, eq(visitDestinations.visitId, visits.id))
      .innerJoin(destinations, eq(visitDestinations.destinationId, destinations.id))
      .where(whereExpr)
      .groupBy(destinations.id, destinations.name)
      .orderBy(desc(count()), destinations.name),
    db
      .select({
        purpose: visits.purpose,
        count: count(),
      })
      .from(visits)
      .where(whereExpr)
      .groupBy(visits.purpose)
      .orderBy(desc(count())),
    queryFilteredVisitRows(db, whereExpr, { limit: REPORT_PREVIEW_LIMIT }),
  ]);

  const totals = totalsRows[0];
  const totalCount = Number(totals?.totalCount ?? 0);
  const activeCount = Number(totals?.activeCount ?? 0);
  const autoClosedCount = Number(totals?.autoClosedCount ?? 0);
  const anonymizedCount = Number(totals?.anonymizedCount ?? 0);

  return c.json({
    summary: {
      totalCount,
      activeCount,
      checkedOutCount: Math.max(0, totalCount - activeCount),
      autoClosedCount,
      anonymizedCount,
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
    },
    visits: serializedVisits,
    truncated: totalCount > serializedVisits.length,
    rowLimit: REPORT_PREVIEW_LIMIT,
  });
});

adminReportsRoutes.get("/csv", async (c) => {
  const resolved = resolveReportRequest(c);
  if (!resolved.ok) return resolved.response;

  const { db, query, whereExpr } = resolved;
  const fetched = await queryFilteredVisitRows(db, whereExpr, {
    limit: REPORT_CSV_LIMIT + 1,
  });
  const truncated = fetched.length > REPORT_CSV_LIMIT;
  const rows = truncated ? fetched.slice(0, REPORT_CSV_LIMIT) : fetched;

  const headers = [
    "Visit ID",
    "Visitor Name",
    "Contact Number",
    "Purpose",
    "Purpose Details",
    "Destinations",
    "Person Visited",
    "Entry Method",
    "Accompanied By",
    "Check-in",
    "Check-out",
    "Status",
    "Anonymized",
  ];

  const lines = [headers.map(escapeCsvCell).join(",")];
  for (const visit of rows) {
    const status = !visit.checkedOutAt
      ? "Active"
      : visit.autoClosed
        ? "Auto-closed"
        : "Checked out";
    const destinationText = visit.destinations
      .map((item) => (item.otherText ? `${item.name} (${item.otherText})` : item.name))
      .join("; ");

    lines.push(
      [
        visit.id,
        visit.fullName,
        visit.contactNumber ?? "",
        visit.purposeLabel,
        visit.purposeOther ?? "",
        destinationText,
        visit.personVisited ?? "",
        visit.entryMethod === "qr" ? "QR" : "Manual",
        visit.guardianName ?? "",
        formatLocalCsvTimestamp(visit.checkedInAt, query.tzOffsetMinutes),
        formatLocalCsvTimestamp(visit.checkedOutAt, query.tzOffsetMinutes),
        status,
        visit.isAnonymized ? "Yes" : "No",
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }

  const filename = buildReportFilename(query.dateFrom, query.dateTo);
  const csvBody = `\uFEFF${lines.join("\r\n")}\r\n`;

  return new Response(csvBody, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
      ...(truncated
        ? {
            "X-Report-Truncated": "true",
            "X-Report-Row-Limit": String(REPORT_CSV_LIMIT),
          }
        : {}),
    },
  });
});
