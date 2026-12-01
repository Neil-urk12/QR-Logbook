import { randomBytes } from "node:crypto";
import { hashPassword } from "../src/lib/password.ts";
import { backendDir, openScriptClient } from "./libsql-client.mjs";

function randomToken(bytes = 24) {
  return randomBytes(bytes).toString("base64url");
}

async function ensureGateCode(client, kind) {
  const existing = await client.execute({
    sql: "SELECT token FROM gate_codes WHERE kind = ? AND is_active = 1 LIMIT 1",
    args: [kind],
  });

  const existingToken = existing.rows[0]?.token;
  if (typeof existingToken === "string" && existingToken.length > 0) {
    return { token: existingToken, created: false };
  }

  const token = randomToken(24);
  await client.execute({
    sql: "INSERT INTO gate_codes (kind, token, is_active) VALUES (?, ?, 1)",
    args: [kind, token],
  });

  return { token, created: true };
}

async function ensureStaffUser(client, { username, fullName, role }) {
  const existing = await client.execute({
    sql: "SELECT id, username, role FROM users WHERE username = ? LIMIT 1",
    args: [username],
  });

  const row = existing.rows[0];
  if (row?.id) {
    return {
      username: String(row.username),
      role: String(row.role),
      created: false,
      password: null,
    };
  }

  const password = process.env.DEV_STAFF_PASSWORD || randomToken(12);
  const passwordHash = await hashPassword(password);
  await client.execute({
    sql: "INSERT INTO users (full_name, username, password_hash, role, is_active) VALUES (?, ?, ?, ?, 1)",
    args: [fullName, username, passwordHash, role],
  });

  return { username, role, created: true, password };
}

const { client } = await openScriptClient({ remote: false, dir: backendDir });

try {
  const entrance = await ensureGateCode(client, "entrance");
  const exit = await ensureGateCode(client, "exit");
  const admin = await ensureStaffUser(client, {
    username: "admin",
    fullName: "School Administrator",
    role: "admin",
  });
  const guard = await ensureStaffUser(client, {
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
    console.error(
      "Local database tables do not exist yet. Run `pnpm --dir apps/backend db:migrate:local` first.",
    );
    process.exitCode = 1;
  } else {
    throw error;
  }
} finally {
  client.close();
}
