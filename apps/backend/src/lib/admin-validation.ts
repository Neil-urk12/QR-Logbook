import { z } from "zod";
import {
  baseVisitFields,
  isValidContactNumber,
  validateOtherPurpose,
} from "./visit-validation";

export const createUserSchema = z.object({
  fullName: z
    .string()
    .trim()
    .min(2, "Enter the staff member's full name.")
    .max(120, "Full name must be at most 120 characters."),
  username: z
    .string()
    .trim()
    .toLowerCase()
    .regex(
      /^[a-z0-9._-]{3,32}$/,
      "Use 3 to 32 lowercase letters, numbers, '.', '_' or '-'.",
    ),
  role: z.enum(["guard", "admin"], "Select a valid role."),
  password: z
    .string()
    .min(10, "Password must be at least 10 characters.")
    .max(200, "Password must be at most 200 characters."),
});

export const updateUserSchema = z
  .object({
    role: z.enum(["guard", "admin"], "Select a valid role.").optional(),
    isActive: z.boolean().optional(),
  })
  .refine((data) => data.role !== undefined || data.isActive !== undefined, {
    message: "Provide at least one field to update.",
  });

const destinationNameSchema = z
  .string()
  .trim()
  .min(2, "Enter a destination name (at least 2 characters).")
  .max(80, "Destination name must be at most 80 characters.");

export const createDestinationSchema = z.object({
  name: destinationNameSchema,
});

export const updateDestinationSchema = z
  .object({
    name: destinationNameSchema.optional(),
    isActive: z.boolean().optional(),
  })
  .refine((data) => data.name !== undefined || data.isActive !== undefined, {
    message: "Provide at least one field to update.",
  });

export const closingTimeSchema = z.object({
  closingTime: z
    .string()
    .trim()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Enter a valid 24-hour time (HH:MM)."),
});

export const regenerateGateCodeSchema = z.object({
  kind: z.enum(["entrance", "exit"], "Select entrance or exit."),
});

export const auditLogsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

function parseIsoTimestamp(raw: string): Date | null {
  const trimmed = raw.trim();
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?(Z|[+-](\d{2}):(\d{2}))$/.exec(
      trimmed,
    );
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] ? Number(match[6]) : 0;

  if (hour > 23 || minute > 59 || second > 59) return null;
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }

  if (match[7] !== "Z") {
    const tzHours = Number(match[8]);
    const tzMinutes = Number(match[9]);
    if (tzHours > 23 || tzMinutes > 59) return null;
  }

  const ms = Date.parse(trimmed);
  if (Number.isNaN(ms)) return null;
  return new Date(Math.floor(ms / 1000) * 1000);
}

const nullableTrimmed = (max: number, label: string) =>
  z
    .string()
    .trim()
    .max(max, `${label} must be at most ${max} characters.`)
    .nullable()
    .optional()
    .transform((val) => (val && val.length > 0 ? val : undefined));

export const adminUpdateVisitSchema = z
  .object({
    fullName: baseVisitFields.fullName,
    contactNumber: z
      .string()
      .trim()
      .min(1, "Enter a contact number.")
      .refine(isValidContactNumber, "Enter a valid contact number (7 to 15 digits)."),
    purpose: baseVisitFields.purpose,
    purposeOther: nullableTrimmed(120, "Other purpose description"),
    destinations: baseVisitFields.destinations,
    personVisited: nullableTrimmed(120, "Person visited"),
    checkedInAt: z.string().trim().min(1, "Check-in time is required."),
    checkedOutAt: z
      .string()
      .trim()
      .nullable()
      .optional()
      .transform((val) => (val && val.length > 0 ? val : null)),
  })
  .superRefine((data, ctx) => {
    validateOtherPurpose(data, ctx);
    // A future check-in makes every check-out path fail with INVALID_TIME until that moment.
    const nowMs = Date.now();

    const inDate = parseIsoTimestamp(data.checkedInAt);
    if (!inDate) {
      ctx.addIssue({
        code: "custom",
        path: ["checkedInAt"],
        message: "Enter a valid check-in date and time.",
      });
    } else if (inDate.getTime() > nowMs) {
      ctx.addIssue({
        code: "custom",
        path: ["checkedInAt"],
        message: "Check-in time cannot be in the future.",
      });
    }

    if (data.checkedOutAt !== null) {
      const outDate = parseIsoTimestamp(data.checkedOutAt);
      if (!outDate) {
        ctx.addIssue({
          code: "custom",
          path: ["checkedOutAt"],
          message: "Enter a valid check-out date and time.",
        });
      } else if (outDate.getTime() > nowMs) {
        ctx.addIssue({
          code: "custom",
          path: ["checkedOutAt"],
          message: "Check-out time cannot be in the future.",
        });
      } else if (inDate && outDate.getTime() < inDate.getTime()) {
        ctx.addIssue({
          code: "custom",
          path: ["checkedOutAt"],
          message: "Check-out time cannot be earlier than check-in time.",
        });
      }
    }
  })
  .transform((data) => ({
    ...data,
    checkedInDate: parseIsoTimestamp(data.checkedInAt)!,
    checkedOutDate: data.checkedOutAt ? parseIsoTimestamp(data.checkedOutAt)! : null,
  }));
