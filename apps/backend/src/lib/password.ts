/**
 * PBKDF2-SHA256 password hashing via Web Crypto, stored as
 * `pbkdf2-sha256$<iterations>$<salt>$<hash>` (salt and hash base64) so the
 * work factor can be raised later without invalidating existing hashes.
 */

// Deployed Workers reject PBKDF2 above 100,000 iterations; local `wrangler dev` has no cap.
const ITERATIONS = 100_000;
const MAX_SUPPORTED_ITERATIONS = 100_000;
const ALGORITHM_ID = "pbkdf2-sha256";
const SALT_BYTES = 16;
const KEY_BITS = 256;

const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromBase64 = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

async function derive(password: string, salt: Uint8Array, iterations: number) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    key,
    KEY_BITS,
  );
  return new Uint8Array(bits);
}

function parse(stored: string) {
  const [id, rawIterations, salt, hash] = stored.split("$");
  const iterations = Number(rawIterations);
  if (id !== ALGORITHM_ID || !salt || !hash || !Number.isInteger(iterations) || iterations <= 0) {
    return null;
  }
  try {
    return { iterations, salt: fromBase64(salt), hash: fromBase64(hash) };
  } catch {
    return null;
  }
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const hash = await derive(password, salt, ITERATIONS);
  return `${ALGORITHM_ID}$${ITERATIONS}$${toBase64(salt)}$${toBase64(hash)}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parsed = parse(stored);
  if (!parsed || parsed.iterations > MAX_SUPPORTED_ITERATIONS) return false;

  const actual = await derive(password, parsed.salt, parsed.iterations);
  if (actual.length !== parsed.hash.length) return false;

  // Constant-time comparison.
  let diff = 0;
  for (let i = 0; i < actual.length; i++) diff |= actual[i]! ^ parsed.hash[i]!;
  return diff === 0;
}

/** True when a valid hash was made with a different iteration count than today's. */
export function needsRehash(stored: string): boolean {
  const parsed = parse(stored);
  return parsed !== null && parsed.iterations !== ITERATIONS;
}

/** Verify unknown usernames against this so login takes the same time either way. */
export const DUMMY_HASH = `${ALGORITHM_ID}$${ITERATIONS}$${toBase64(new Uint8Array(SALT_BYTES))}$${toBase64(new Uint8Array(KEY_BITS / 8))}`;
