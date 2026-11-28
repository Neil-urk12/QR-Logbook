import type { purposes } from "../db/schema";

export const OTHER_DESTINATION_NAME = "Other";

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
