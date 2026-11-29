import { randomBytes } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getPlatformProxy } from "wrangler";
import { hashPassword } from "../src/lib/password.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const configPath = resolve(__dirname, "../wrangler.jsonc");

function randomToken(bytes = 24) {
  return randomBytes(bytes).toString("base64url");
}

async function ensureGateCode(db, kind) {
  const existing = await db
    .prepare("SELECT token FROM gate_codes WHERE kind = ? AND is_active = 1 LIMIT 1")
    .bind(kind)
    .first();

  if (existing?.token) {
    return { token: existing.token, created: false };
  }

  const token = randomToken(24);
  await db
    .prepare("INSERT INTO gate_codes (kind, token, is_active) VALUES (?, ?, 1)")
    .bind(kind, token)
    .run();

  return { token, created: true };
}

async function ensureStaffUser(db, { username, fullName, role }) {
  const existing = await db
    .prepare("SELECT id, username, role FROM users WHERE username = ? LIMIT 1")
    .bind(username)
    .first();

  if (existing?.id) {
    return { username: existing.username, role: existing.role, created: false, password: null };
  }

  const password = process.env.DEV_STAFF_PASSWORD || randomToken(12);
  const passwordHash = await hashPassword(password);
  await db
    .prepare(
      "INSERT INTO users (full_name, username, password_hash, role, is_active) VALUES (?, ?, ?, ?, 1)",
    )
    .bind(fullName, username, passwordHash, role)
    .run();

  return { username, role, created: true, password };
}

const proxy = await getPlatformProxy({
  configPath,
  persist: true,
  remoteBindings: false,
});

try {
  const db = proxy.env.DB;
  const entrance = await ensureGateCode(db, "entrance");
  const exit = await ensureGateCode(db, "exit");
  const admin = await ensureStaffUser(db, {
    username: "admin",
    fullName: "School Administrator",
    role: "admin",
  });
  const guard = await ensureStaffUser(db, {
    username: "guard",
    fullName: "Main Gate Guard",
    role: "guard",
  });

  console.log(`Entrance code (${entrance.created ? "created" : "existing"}): ${entrance.token}`);
  console.log(`Exit code     (${exit.created ? "created" : "existing"}): ${exit.token}`);
  console.log(`Local Entrance QR URL: http://localhost:5173/check-in?code=${entrance.token}`);
  console.log(`Local Exit QR URL:     http://localhost:5173/check-out?code=${exit.token}`);

  for (const account of [admin, guard]) {
    if (account.created) {
      console.log(
        `Created ${account.role} account -> username: ${account.username} | password: ${account.password}`,
      );
    } else {
      console.log(`Existing ${account.role} account -> username: ${account.username}`);
    }
  }
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes("no such table")) {
    console.error("Local D1 tables do not exist yet. Run `pnpm --dir apps/backend db:migrate:local` first.");
    process.exitCode = 1;
  } else {
    throw error;
  }
} finally {
  await proxy.dispose();
}
