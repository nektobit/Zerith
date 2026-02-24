import { createHash } from "node:crypto";

import type { DbClient } from "../db/client";
import { mcpAuditLog } from "../db/schema";

export interface AuditRecordInput {
  requestId: string;
  actorType: "user" | "agent";
  actorId: string;
  toolName: string;
  scopes: string[];
  input: unknown;
  outcome: "ok" | "error";
  latencyMs: number;
  errorCode?: string;
  metadata?: Record<string, unknown>;
}

export function hashInputPayload(payload: unknown): string {
  const json = JSON.stringify(payload ?? null);
  return createHash("sha256").update(json).digest("hex");
}

export async function appendAuditRecord(db: DbClient, input: AuditRecordInput): Promise<void> {
  await db.insert(mcpAuditLog).values({
    requestId: input.requestId,
    actorType: input.actorType,
    actorId: input.actorId,
    toolName: input.toolName,
    inputHash: hashInputPayload(input.input),
    outcome: input.outcome,
    latencyMs: input.latencyMs,
    scopes: input.scopes,
    errorCode: input.errorCode,
    metadata: input.metadata ?? {},
  });
}
