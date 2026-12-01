import type { Client } from "@libsql/client/web";

export type StaffRole = "guard" | "admin";

export interface AuthUser {
  id: number;
  fullName: string;
  username: string;
  role: StaffRole;
}

export type AppVariables = {
  authUser: AuthUser;
  sessionId: string;
};

export type AppBindings = Env & {
  TURSO_DATABASE_URL?: string;
  TURSO_AUTH_TOKEN?: string;
  /** Test-only injected libSQL client (e.g. in-memory DB in Vitest). */
  __TEST_LIBSQL_CLIENT?: Client;
};

export type AppEnv = {
  Bindings: AppBindings;
  Variables: AppVariables;
};
