import { PermissionDeniedError, type Scope } from "@zerith/sync-kit";

import type { AuthContext } from "../auth/auth";

export type DomainAction =
  | "task.read"
  | "task.create"
  | "task.rename"
  | "task.complete"
  | "task.delete"
  | "schema.read"
  | "audit.read"
  | "sync.read"
  | "token.issue";

const ACTION_SCOPE: Record<DomainAction, Scope> = {
  "task.read": "tasks:read",
  "task.create": "tasks:write",
  "task.rename": "tasks:write",
  "task.complete": "tasks:write",
  "task.delete": "tasks:admin",
  "schema.read": "schema:read",
  "audit.read": "audit:read",
  "sync.read": "sync:ops",
  "token.issue": "mcp:admin",
};

export function authorize(auth: AuthContext, action: DomainAction): void {
  const requiredScope = ACTION_SCOPE[action];
  if (!auth.scopes.has(requiredScope)) {
    throw new PermissionDeniedError(`Action ${action} requires ${requiredScope}`);
  }
}
