import type { purposes } from "../db/schema";

export const OTHER_DESTINATION_NAME = "Other";
export const CLOSING_TIME_KEY = "closing_time";
export const DEFAULT_CLOSING_TIME = "17:00";
// Philippine Standard Time (UTC+8, no DST), matching Date.getTimezoneOffset() sign convention.
export const SCHOOL_TZ_OFFSET_MINUTES = -480;
// SQLite limits host parameters per query (default 999); keep IN(...) chunks safely below it.
export const IN_ARRAY_CHUNK_SIZE = 400;

export const PURPOSE_LABELS: Record<(typeof purposes)[number], string> = {
  document_request: "Document request",
  payment: "Payment",
  enrollment: "Enrollment/Admission",
  appointment: "Meeting/Appointment",
  delivery: "Delivery",
  other: "Other",
};

export function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Generate a cryptographically random URL-safe token. */
export function generateToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
}

/** Current server time truncated to whole seconds to match SQLite unixepoch() columns. */
export function nowTimestamp(): Date {
  return new Date(Math.floor(Date.now() / 1000) * 1000);
}
