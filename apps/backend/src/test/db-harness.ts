import { createClient, type Client } from "@libsql/client";
import { migrate } from "drizzle-orm/libsql/migrator";
import { createDb, gateCodes } from "../db";
import type { AppBindings } from "../types";

export interface TestContext {
  env: AppBindings;
  client: Client;
  dispose: () => Promise<void>;
}

function createTestRateLimiter(maxPerBucket: number): RateLimit {
  const counts = new Map<string, number>();
  return {
    limit: async ({ key }) => {
      const next = (counts.get(key) ?? 0) + 1;
      counts.set(key, next);
      return { success: next <= maxPerBucket };
    },
  };
}

export async function createTestDbContext(): Promise<TestContext> {
  const client = createClient({ url: ":memory:" });
  const db = createDb(client);
  await migrate(db, { migrationsFolder: "./drizzle" });

  const env: AppBindings = {
    __TEST_LIBSQL_CLIENT: client,
    PUBLIC_RATE_LIMITER: createTestRateLimiter(30),
    LOGIN_RATE_LIMITER: createTestRateLimiter(10),
  };

  return {
    env,
    client,
    dispose: async () => {
      client.close();
    },
  };
}

export async function seedEntranceCode(env: AppBindings, token: string, isActive = true) {
  return seedGateCode(env, "entrance", token, isActive);
}

export async function seedGateCode(
  env: AppBindings,
  kind: "entrance" | "exit",
  token: string,
  isActive = true,
) {
  const db = createDb(env);
  await db.insert(gateCodes).values({
    kind,
    token,
    isActive,
  });
}
