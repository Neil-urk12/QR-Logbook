import { createClient, type Client } from "@libsql/client/web";
import type { LibSQLDatabase } from "drizzle-orm/libsql";
import { drizzle } from "drizzle-orm/libsql/web";
import type { AppBindings } from "../types";
import * as schema from "./schema";

export type Database = LibSQLDatabase<typeof schema>;

function isLibsqlClient(value: AppBindings | Client): value is Client {
  return (
    typeof (value as Client).execute === "function" &&
    typeof (value as Client).batch === "function"
  );
}

/** Create a Drizzle libSQL client from Worker bindings or a test client. */
export function createDb(envOrClient: AppBindings | Client): Database {
  if (isLibsqlClient(envOrClient)) {
    return drizzle(envOrClient, { schema });
  }

  if (envOrClient.__TEST_LIBSQL_CLIENT) {
    return drizzle(envOrClient.__TEST_LIBSQL_CLIENT, { schema });
  }

  const url = envOrClient.TURSO_DATABASE_URL?.trim();
  if (!url) {
    throw new Error("Missing TURSO_DATABASE_URL environment binding.");
  }

  const authToken = envOrClient.TURSO_AUTH_TOKEN?.trim() || undefined;
  return drizzle(createClient({ url, authToken }), { schema });
}

export * from "./schema";
