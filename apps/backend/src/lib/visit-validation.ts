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

export const checkInSchema = z
  .object({
    entranceCode: z.string().trim().min(1, "Entrance code is required."),
    fullName: z
      .string()
      .trim()
      .min(2, "Enter the visitor's full name.")
      .max(120, "Full name must be at most 120 characters."),
    contactNumber: z
      .string()
      .trim()
      .min(1, "Enter a contact number.")
      .refine(isValidContactNumber, "Enter a valid contact number (7 to 15 digits)."),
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
  })
  .superRefine((data, ctx) => {
    if (data.purpose === "other" && (!data.purposeOther || data.purposeOther.length < 2)) {
      ctx.addIssue({
        code: "custom",
        path: ["purposeOther"],
        message: "Describe the purpose of the visit.",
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
