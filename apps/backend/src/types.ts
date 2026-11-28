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

export type AppEnv = {
  Bindings: Env;
  Variables: AppVariables;
};
