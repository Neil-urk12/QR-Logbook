import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { backendDir, getLocalServerConfig, isServerReachable } from "./libsql-client.mjs";

const local = getLocalServerConfig(backendDir);
const children = [];
let shuttingDown = false;
const isPosix = process.platform !== "win32";

function terminateChild(child) {
  if (!child.pid) return;
  try {
    if (isPosix) {
      process.kill(-child.pid, "SIGTERM");
    } else {
      child.kill("SIGTERM");
    }
  } catch {
    // Child already exited.
  }
}

function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    terminateChild(child);
  }
  process.exitCode = exitCode;
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

async function waitForTurso(url, authToken, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isServerReachable(url, authToken)) return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

if (local.isLocalHttp && !(await isServerReachable(local.url, local.authToken))) {
  const tursoDir = resolve(backendDir, ".turso");
  mkdirSync(tursoDir, { recursive: true });
  const dbFile = resolve(tursoDir, "local.db");

  const tursoProc = spawn("turso", ["dev", "--db-file", dbFile, "--port", String(local.port)], {
    cwd: backendDir,
    stdio: "inherit",
    detached: isPosix,
  });
  children.push(tursoProc);

  tursoProc.on("error", (err) => {
    if (err && "code" in err && err.code === "ENOENT") {
      console.error(
        "The `turso` CLI was not found on PATH. Install it (https://docs.turso.tech/cli/installation) or point TURSO_DATABASE_URL in .dev.vars at a running Turso/libSQL URL.",
      );
    } else {
      console.error("Failed to start `turso dev`:", err);
    }
    shutdown(1);
  });

  tursoProc.on("exit", (code) => {
    if (!shuttingDown) {
      console.error(`turso dev exited unexpectedly with code ${code ?? 1}.`);
      shutdown(code ?? 1);
    }
  });

  const ready = await waitForTurso(local.url, local.authToken);
  if (!ready && !shuttingDown) {
    console.error(`Timed out waiting for turso dev at ${local.url}.`);
    shutdown(1);
  }
}

if (!shuttingDown) {
  const wranglerBin = resolve(
    backendDir,
    "node_modules/.bin",
    process.platform === "win32" ? "wrangler.cmd" : "wrangler",
  );
  const wranglerArgs = ["dev"];
  if (!existsSync(resolve(backendDir, ".dev.vars")) && !process.env.TURSO_DATABASE_URL) {
    wranglerArgs.push("--var", `TURSO_DATABASE_URL:${local.url}`);
  }

  const wranglerProc = spawn(wranglerBin, wranglerArgs, {
    cwd: backendDir,
    stdio: "inherit",
    detached: isPosix,
  });
  children.push(wranglerProc);

  wranglerProc.on("exit", (code) => {
    shutdown(code ?? 0);
  });
}
