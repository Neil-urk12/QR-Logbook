import { migrate } from "drizzle-orm/d1/migrator";
import { getPlatformProxy } from "wrangler";
import { createDb, gateCodes } from "../db";

export interface TestContext {
  env: Env;
  dispose: () => Promise<void>;
}

export async function createTestD1Context(): Promise<TestContext> {
  const proxy = await getPlatformProxy<Env>({
    configPath: "./wrangler.jsonc",
    persist: false,
    remoteBindings: false,
  });

  const db = createDb(proxy.env.DB);
  await migrate(db, { migrationsFolder: "./drizzle" });

  return {
    env: proxy.env,
    dispose: () => proxy.dispose(),
  };
}

export async function seedEntranceCode(env: Env, token: string, isActive = true) {
  const db = createDb(env.DB);
  await db.insert(gateCodes).values({
    kind: "entrance",
    token,
    isActive,
  });
}

export async function seedGateCode(
  env: Env,
  kind: "entrance" | "exit",
  token: string,
  isActive = true,
) {
  const db = createDb(env.DB);
  await db.insert(gateCodes).values({
    kind,
    token,
    isActive,
  });
}
