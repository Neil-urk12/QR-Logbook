import { z } from "zod";
import { purposes } from "../db/schema";

const PHONE_CHAR_PATTERN = /^\+?[\d\s()-]+$/;

export function isValidContactNumber(value: string): boolean {
  const trimmed = value.trim();
  if (!PHONE_CHAR_PATTERN.test(trimmed)) return false;
  const digits = trimmed.replace(/\D/g, "");
  return digits.length >= 7 && digits.length <= 15;
}

const optionalTrimmed = (max: number, label: string) =>
  z
    .string()
    .trim()
    .max(max, `${label} must be at most ${max} characters.`)
    .optional()
    .transform((val) => (val && val.length > 0 ? val : undefined));

export const destinationSelectionSchema = z.object({
  destinationId: z.number().int().positive("Choose a valid destination."),
  otherText: optionalTrimmed(120, "Other destination description"),
});

export const baseVisitFields = {
  fullName: z
    .string()
    .trim()
    .min(2, "Enter the visitor's full name.")
    .max(120, "Full name must be at most 120 characters."),
  purpose: z.enum(purposes, "Select a purpose for the visit."),
  purposeOther: optionalTrimmed(120, "Other purpose description"),
  destinations: z
    .array(destinationSelectionSchema)
    .min(1, "Select at least one destination.")
    .max(20, "Too many destinations selected.")
    .refine(
      (items) => new Set(items.map((item) => item.destinationId)).size === items.length,
      "Duplicate destinations are not allowed.",
    ),
  personVisited: optionalTrimmed(120, "Person visited"),
};

export function validateOtherPurpose(
  data: { purpose: (typeof purposes)[number]; purposeOther?: string },
  ctx: z.RefinementCtx,
) {
  if (data.purpose === "other" && (!data.purposeOther || data.purposeOther.length < 2)) {
    ctx.addIssue({
      code: "custom",
      path: ["purposeOther"],
      message: "Describe the purpose of the visit.",
    });
  }
}

export const checkInSchema = z
  .object({
    entranceCode: z.string().trim().min(1, "Entrance code is required."),
    contactNumber: z
      .string()
      .trim()
      .min(1, "Enter a contact number.")
      .refine(isValidContactNumber, "Enter a valid contact number (7 to 15 digits)."),
    ...baseVisitFields,
  })
  .superRefine(validateOtherPurpose);

export const manualCheckInSchema = z
  .object({
    isChild: z.boolean().optional().default(false),
    accompaniedByVisitId: z.number().int().positive("Select an active guardian visit.").optional(),
    contactNumber: z.string().trim().optional(),
    ...baseVisitFields,
  })
  .superRefine((data, ctx) => {
    validateOtherPurpose(data, ctx);
    if (data.isChild) {
      if (!data.accompaniedByVisitId) {
        ctx.addIssue({
          code: "custom",
          path: ["accompaniedByVisitId"],
          message: "Select the guardian's active visit.",
        });
      }
      return;
    }

    const contact = data.contactNumber?.trim() ?? "";
    if (!contact) {
      ctx.addIssue({
        code: "custom",
        path: ["contactNumber"],
        message: "Enter a contact number.",
      });
    } else if (!isValidContactNumber(contact)) {
      ctx.addIssue({
        code: "custom",
        path: ["contactNumber"],
        message: "Enter a valid contact number (7 to 15 digits).",
      });
    }
  });

export const rememberedVisitsSchema = z.object({
  entranceCode: z.string().trim().min(1, "Entrance code is required."),
  checkoutTokens: z.array(z.string().trim().min(1)).max(50),
});

export const rememberedCheckoutSchema = z.object({
  entranceCode: z.string().trim().min(1, "Entrance code is required."),
  checkoutToken: z.string().trim().min(1, "Check-out token is required."),
});

export const exitPreviewSchema = z.object({
  exitCode: z.string().trim().min(1, "Exit code is required."),
  checkoutTokens: z.array(z.string().trim().min(1)).max(50),
});

export const exitCheckoutSchema = z.object({
  exitCode: z.string().trim().min(1, "Exit code is required."),
  checkoutTokens: z
    .array(z.string().trim().min(1))
    .min(1, "Select at least one visit to check out.")
    .max(50),
});

export const tzOffsetSchema = z.coerce.number().int().min(-840).max(720).default(-480);

const optionalSearchParam = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((val) => (val && val.length > 0 ? val : undefined));

const visitFilterShape = {
  q: optionalSearchParam(120),
  dateFrom: optionalSearchParam(10),
  dateTo: optionalSearchParam(10),
  tzOffsetMinutes: tzOffsetSchema,
  purpose: z
    .enum(purposes)
    .optional()
    .or(z.literal("").transform(() => undefined)),
  destinationId: z.preprocess(
    (val) => (val === "" || val === undefined ? undefined : val),
    z.coerce.number().int().positive().optional(),
  ),
  personVisited: optionalSearchParam(120),
  autoClosed: z
    .enum(["true", "false"])
    .optional()
    .or(z.literal("").transform(() => undefined)),
};

function validateVisitDateRange(
  data: { dateFrom?: string; dateTo?: string },
  ctx: z.RefinementCtx,
) {
  const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
  if (data.dateFrom && !dateRegex.test(data.dateFrom)) {
    ctx.addIssue({ code: "custom", path: ["dateFrom"], message: "Invalid start date." });
  }
  if (data.dateTo && !dateRegex.test(data.dateTo)) {
    ctx.addIssue({ code: "custom", path: ["dateTo"], message: "Invalid end date." });
  }
  if (
    data.dateFrom &&
    data.dateTo &&
    dateRegex.test(data.dateFrom) &&
    dateRegex.test(data.dateTo) &&
    data.dateFrom > data.dateTo
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["dateTo"],
      message: "End date must be on or after start date.",
    });
  }
}

export const reportQuerySchema = z.object(visitFilterShape).superRefine(validateVisitDateRange);

export type VisitFilterQuery = z.infer<typeof reportQuerySchema>;

export const logbookQuerySchema = z
  .object({
    ...visitFilterShape,
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
  })
  .superRefine(validateVisitDateRange);

export function readVisitFilterQuery(getParam: (key: string) => string | undefined) {
  return {
    q: getParam("q"),
    dateFrom: getParam("dateFrom"),
    dateTo: getParam("dateTo"),
    tzOffsetMinutes: getParam("tzOffsetMinutes"),
    purpose: getParam("purpose"),
    destinationId: getParam("destinationId"),
    personVisited: getParam("personVisited"),
    autoClosed: getParam("autoClosed"),
  };
}

export function extractFieldErrors(error: z.ZodError): Record<string, string> {
  const fieldErrors: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path[0] ? String(issue.path[0]) : "form";
    if (!(key in fieldErrors)) {
      fieldErrors[key] = issue.message;
    }
  }
  return fieldErrors;
}
