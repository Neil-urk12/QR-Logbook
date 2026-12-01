import { createClient } from "@libsql/client";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
export const backendDir = resolve(__dirname, "..");
export const DEFAULT_LOCAL_TURSO_URL = "http://127.0.0.1:8088";

export function readDevVars(dir = backendDir) {
  const path = resolve(dir, ".dev.vars");
  if (!existsSync(path)) return {};
  const vars = {};
  for (const rawLine of readFileSync(path, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    vars[key] = value;
  }
  return vars;
}

export function getLocalServerConfig(dir = backendDir) {
  const devVars = readDevVars(dir);
  const url =
    process.env.TURSO_DATABASE_URL?.trim() ||
    devVars.TURSO_DATABASE_URL?.trim() ||
    DEFAULT_LOCAL_TURSO_URL;
  const authToken =
    process.env.TURSO_AUTH_TOKEN?.trim() || devVars.TURSO_AUTH_TOKEN?.trim() || undefined;

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return { url, authToken, isLocalHttp: false, port: 8088 };
  }

  const isLocalHttp =
    parsed.protocol === "http:" &&
    (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost");
  const port = parsed.port ? Number(parsed.port) : 80;
  return { url, authToken, isLocalHttp, port };
}

export async function isServerReachable(url, authToken) {
  try {
    const headers = { "Content-Type": "application/json" };
    if (authToken) headers.Authorization = `Bearer ${authToken}`;
    const res = await fetch(new URL("/v2/pipeline", url), {
      method: "POST",
      headers,
      body: '{"requests":[]}',
      signal: AbortSignal.timeout(300),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export function isUniqueConstraintError(error) {
  const seen = new Set();
  let current = error;
  while (current && !seen.has(current)) {
    seen.add(current);
    const message = current instanceof Error ? current.message : String(current);
    if (
      message.includes("UNIQUE constraint failed") ||
      message.includes("SQLITE_CONSTRAINT_UNIQUE")
    ) {
      return true;
    }
    current = typeof current === "object" && "cause" in current ? current.cause : null;
  }
  return false;
}

export async function openScriptClient({ remote = false, dir = backendDir } = {}) {
  if (remote) {
    const url = process.env.TURSO_DATABASE_URL?.trim();
    if (!url) {
      throw new Error(
        "Set TURSO_DATABASE_URL (and TURSO_AUTH_TOKEN for remote Turso) before running a remote command.",
      );
    }
    const authToken = process.env.TURSO_AUTH_TOKEN?.trim() || undefined;
    return { client: createClient({ url, authToken }), url };
  }

  const local = getLocalServerConfig(dir);
  if (local.isLocalHttp && (await isServerReachable(local.url, local.authToken))) {
    return {
      client: createClient({ url: local.url, authToken: local.authToken }),
      url: local.url,
    };
  }

  if (process.env.TURSO_DATABASE_URL?.trim()) {
    const url = process.env.TURSO_DATABASE_URL.trim();
    const authToken = process.env.TURSO_AUTH_TOKEN?.trim() || undefined;
    return { client: createClient({ url, authToken }), url };
  }

  const tursoDir = resolve(dir, ".turso");
  mkdirSync(tursoDir, { recursive: true });
  const fileUrl = `file:${resolve(tursoDir, "local.db")}`;
  return { client: createClient({ url: fileUrl }), url: fileUrl };
}
