import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { parseArgs } from "node:util";
import { hashPassword } from "../src/lib/password.ts";
import { backendDir, isUniqueConstraintError, openScriptClient } from "./libsql-client.mjs";

if (process.argv.some((arg) => arg === "--password" || arg.startsWith("--password="))) {
  console.error(
    "Passing passwords via --password is not supported; use STAFF_PASSWORD, --generate, or the interactive prompt.",
  );
  process.exit(1);
}

let values;
try {
  ({ values } = parseArgs({
    options: {
      username: { type: "string" },
      name: { type: "string" },
      role: { type: "string" },
      generate: { type: "boolean", default: false },
      remote: { type: "boolean", default: false },
    },
  }));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

const username = values.username?.trim().toLowerCase() ?? "";
const fullName = values.name?.trim() ?? "";
const role = values.role?.trim().toLowerCase() ?? "";

if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
  console.error("Invalid --username (use 3-32 lowercase letters, numbers, '.', '_' or '-').");
  process.exit(1);
}
if (fullName.length < 2) {
  console.error("Provide --name (at least 2 characters).");
  process.exit(1);
}
if (role !== "admin" && role !== "guard") {
  console.error("Provide --role admin or --role guard.");
  process.exit(1);
}

/** Prompt for a password without echoing characters to a TTY. */
async function promptPassword(promptText) {
  if (!process.stdin.isTTY) {
    const rl = createInterface({ input: process.stdin });
    try {
      return await rl.question("");
    } finally {
      rl.close();
    }
  }

  process.stderr.write(promptText);
  const mutedOutput = new Writable({
    write(_chunk, _encoding, callback) {
      callback();
    },
  });
  const rl = createInterface({ input: process.stdin, output: mutedOutput, terminal: true });
  try {
    return await rl.question("");
  } finally {
    rl.close();
    process.stderr.write("\n");
  }
}

let password = process.env.STAFF_PASSWORD ?? "";
let generated = false;
if (!password && values.generate) {
  password = randomBytes(12).toString("base64url");
  generated = true;
}
if (!password) {
  try {
    password = await promptPassword(`Password for ${username} (${role}): `);
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      console.error("Aborted.");
      process.exit(1);
    }
    throw error;
  }
}

if (password.length < 10) {
  console.error("Password must be at least 10 characters.");
  process.exit(1);
}

const passwordHash = await hashPassword(password);
const { client } = await openScriptClient({ remote: values.remote, dir: backendDir });

try {
  await client.execute({
    sql: "INSERT INTO users (full_name, username, password_hash, role, is_active) VALUES (?, ?, ?, ?, 1)",
    args: [fullName, username, passwordHash, role],
  });
} catch (error) {
  if (isUniqueConstraintError(error)) {
    console.error(`Username "${username}" already exists.`);
    process.exitCode = 1;
  } else {
    throw error;
  }
} finally {
  client.close();
}

if (!process.exitCode) {
  console.log(`Created ${role} account: ${username} (${fullName})`);
  if (generated) {
    console.log(`Generated password (save now): ${password}`);
  }
}
