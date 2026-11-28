import { randomBytes } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getPlatformProxy } from "wrangler";

const __dirname = dirname(fileURLToPath(import.meta.url));
const configPath = resolve(__dirname, "../wrangler.jsonc");

function randomToken() {
  return randomBytes(24).toString("base64url");
}

async function ensureGateCode(db, kind) {
  const existing = await db
    .prepare("SELECT token FROM gate_codes WHERE kind = ? AND is_active = 1 LIMIT 1")
    .bind(kind)
    .first();

  if (existing?.token) {
    return { token: existing.token, created: false };
  }

  const token = randomToken();
  await db
    .prepare("INSERT INTO gate_codes (kind, token, is_active) VALUES (?, ?, 1)")
    .bind(kind, token)
    .run();

  return { token, created: true };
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

  console.log(
    `Entrance code (${entrance.created ? "created" : "existing"}): ${entrance.token}`,
  );
  console.log(`Exit code     (${exit.created ? "created" : "existing"}): ${exit.token}`);
  console.log(`Local QR URL: http://localhost:5173/check-in?code=${entrance.token}`);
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
