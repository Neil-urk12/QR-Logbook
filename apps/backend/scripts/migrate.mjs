import { drizzle } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { backendDir, openScriptClient } from "./libsql-client.mjs";

const { values } = parseArgs({
  options: {
    remote: { type: "boolean", default: false },
  },
});

const { client, url } = await openScriptClient({ remote: values.remote, dir: backendDir });
try {
  const db = drizzle(client);
  await migrate(db, { migrationsFolder: resolve(backendDir, "drizzle") });
  console.log(`Applied migrations to ${values.remote ? "remote Turso" : "local libSQL"} (${url}).`);
} finally {
  client.close();
}
