import { PermissionDeniedError, Scope, SCOPE_SET } from "@zerith/sync-kit";

export const MCP_PROTOCOL_VERSION = "2025-06-18";
export const TOOL_MANIFEST_VERSION = "1.0.0";

// Static release checksum for the MCP manifest and resource contracts.
export const TOOL_MANIFEST_CHECKSUM = "sha256:9ed803f50e37d599579268f691816daf13d7105b2ededcb32b488c81328e1640";

export const MAX_RPC_PAYLOAD_BYTES = 64 * 1024;
export const DEFAULT_RATE_LIMIT_WINDOW_MS = 1000;

const counters = new Map<string, { count: number; windowStartedAt: number }>();

export interface PolicyContext {
  agentId: string;
  scopes: ReadonlySet<Scope>;
}

export function parseScopes(raw: string | null): ReadonlySet<Scope> {
  if (!raw || raw.trim().length === 0) {
    return new Set<Scope>(["tasks:read"]);
  }

  const next = new Set<Scope>();
  for (const candidate of raw.split(",")) {
    const scope = candidate.trim() as Scope;
    if (SCOPE_SET.has(scope)) {
      next.add(scope);
    }
  }

  if (next.size === 0) {
    next.add("tasks:read");
  }

  return next;
}

export function enforceScopes(context: PolicyContext, requiredScopes: Scope[]): void {
  for (const scope of requiredScopes) {
    if (!context.scopes.has(scope)) {
      throw new PermissionDeniedError(`Missing required scope: ${scope}`);
    }
  }
}

export function enforcePayloadLimit(payloadBytes: number, maxBytes = MAX_RPC_PAYLOAD_BYTES): void {
  if (payloadBytes > maxBytes) {
    throw new PermissionDeniedError(`Payload too large: ${payloadBytes} bytes`);
  }
}

export function enforceRateLimit(input: {
  agentId: string;
  toolName: string;
  maxPerWindow: number;
  windowMs?: number;
}): void {
  const now = Date.now();
  const windowMs = input.windowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS;
  const key = `${input.agentId}:${input.toolName}`;

  const current = counters.get(key);
  if (!current || now - current.windowStartedAt >= windowMs) {
    counters.set(key, {
      count: 1,
      windowStartedAt: now,
    });
    return;
  }

  if (current.count >= input.maxPerWindow) {
    throw new PermissionDeniedError(`Rate limit exceeded for tool ${input.toolName}`);
  }

  current.count += 1;
  counters.set(key, current);
}

export function clearRateLimitState(): void {
  counters.clear();
}
