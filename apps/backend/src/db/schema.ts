import { sql } from "drizzle-orm";
import {
  type AnySQLiteColumn,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";

// Terms follow CONTEXT.md at the repo root.

const createdAt = () =>
  integer("created_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`);

export const users = sqliteTable("users", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  fullName: text("full_name").notNull(),
  username: text("username").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  role: text("role", { enum: ["guard", "admin"] }).notNull(),
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
  failedLoginAttempts: integer("failed_login_attempts").notNull().default(0),
  lockedUntil: integer("locked_until", { mode: "timestamp" }),
  createdAt: createdAt(),
});

export const sessions = sqliteTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: integer("expires_at", { mode: "timestamp" }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("idx_sessions_user_id").on(t.userId)],
);

export const destinations = sqliteTable("destinations", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull().unique(),
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
});

export const purposes = [
  "document_request",
  "payment",
  "enrollment",
  "appointment",
  "delivery",
  "other",
] as const;

export const visits = sqliteTable(
  "visits",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    checkoutToken: text("checkout_token").notNull().unique(),
    // Nullable so anonymization can clear them after one year.
    fullName: text("full_name"),
    contactNumber: text("contact_number"),
    purpose: text("purpose", { enum: purposes }).notNull(),
    purposeOther: text("purpose_other"),
    personVisited: text("person_visited"),
    accompaniedByVisitId: integer("accompanied_by_visit_id").references(
      (): AnySQLiteColumn => visits.id,
    ),
    entryMethod: text("entry_method", { enum: ["qr", "manual"] }).notNull(),
    registeredBy: integer("registered_by").references(() => users.id),
    checkedInAt: integer("checked_in_at", { mode: "timestamp" })
      .notNull()
      .default(sql`(unixepoch())`),
    checkedOutAt: integer("checked_out_at", { mode: "timestamp" }),
    checkedOutBy: integer("checked_out_by").references(() => users.id),
    autoClosed: integer("auto_closed", { mode: "boolean" }).notNull().default(false),
    anonymizedAt: integer("anonymized_at", { mode: "timestamp" }),
  },
  (t) => [
    index("idx_visits_checked_in_at").on(t.checkedInAt),
    index("idx_visits_checked_out_at").on(t.checkedOutAt),
    index("idx_visits_accompanied_by").on(t.accompaniedByVisitId),
  ],
);

export const visitDestinations = sqliteTable(
  "visit_destinations",
  {
    visitId: integer("visit_id")
      .notNull()
      .references(() => visits.id, { onDelete: "cascade" }),
    destinationId: integer("destination_id")
      .notNull()
      .references(() => destinations.id),
    otherText: text("other_text"),
  },
  (t) => [primaryKey({ columns: [t.visitId, t.destinationId] })],
);

export const gateCodes = sqliteTable("gate_codes", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  kind: text("kind", { enum: ["entrance", "exit"] }).notNull(),
  token: text("token").notNull().unique(),
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
  createdBy: integer("created_by").references(() => users.id),
  createdAt: createdAt(),
});

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedBy: integer("updated_by").references(() => users.id),
  updatedAt: integer("updated_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
});

export const auditLogs = sqliteTable("audit_logs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id")
    .notNull()
    .references(() => users.id),
  action: text("action").notNull(),
  // Not a foreign key: the log must outlive a deleted visit.
  visitId: integer("visit_id"),
  details: text("details"),
  createdAt: createdAt(),
});
