import { Scope, SCOPE_SET, PermissionDeniedError } from "@zerith/sync-kit";

export interface AuthContext {
  userId: string;
  scopes: ReadonlySet<Scope>;
  requestId: string;
  agentId: string;
}

const USER_HEADER = "x-app-user-id";
const SCOPES_HEADER = process.env.APP_SCOPE_HEADER ?? "x-app-scopes";
const REQUEST_ID_HEADER = process.env.APP_REQUEST_ID_HEADER ?? "x-request-id";
const AGENT_ID_HEADER = "x-agent-id";

function parseScopes(raw: string | null): ReadonlySet<Scope> {
  if (!raw || raw.trim().length === 0) {
    return new Set<Scope>(["tasks:read", "tasks:write"]);
  }

  const next = new Set<Scope>();
  for (const chunk of raw.split(",")) {
    const value = chunk.trim() as Scope;
    if (SCOPE_SET.has(value)) {
      next.add(value);
    }
  }

  if (next.size === 0) {
    next.add("tasks:read");
  }

  return next;
}

export function resolveAuthContext(request: Request): AuthContext {
  const userId = request.headers.get(USER_HEADER) ?? process.env.APP_USER_ID ?? "anon";
  const requestId = request.headers.get(REQUEST_ID_HEADER) ?? crypto.randomUUID();
  const agentId = request.headers.get(AGENT_ID_HEADER) ?? "interactive-user";
  const scopes = parseScopes(request.headers.get(SCOPES_HEADER));

  return {
    userId,
    scopes,
    requestId,
    agentId,
  };
}

export function hasScope(auth: AuthContext, scope: Scope): boolean {
  return auth.scopes.has(scope);
}

export function requireScope(auth: AuthContext, scope: Scope): void {
  if (!hasScope(auth, scope)) {
    throw new PermissionDeniedError(`Missing required scope: ${scope}`);
  }
}
