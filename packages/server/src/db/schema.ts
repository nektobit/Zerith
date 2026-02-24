import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

export const task = pgTable(
  "task",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    title: text("title").notNull(),
    done: boolean("done").notNull().default(false),
    deleted: boolean("deleted").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    byUserUpdated: index("task_user_updated_idx").on(table.userId, table.updatedAt),
  }),
);

export const requestDedup = pgTable(
  "request_dedup",
  {
    userId: text("user_id").notNull(),
    actionKey: text("action_key").notNull(),
    clientId: text("client_id").notNull(),
    responseJson: jsonb("response_json").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    pk: primaryKey({
      columns: [table.userId, table.actionKey, table.clientId],
      name: "request_dedup_pk",
    }),
    byExpiry: index("request_dedup_expiry_idx").on(table.expiresAt),
  }),
);

export const mcpAuditLog = pgTable(
  "mcp_audit_log",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    requestId: text("request_id").notNull(),
    actorType: text("actor_type").notNull(),
    actorId: text("actor_id").notNull(),
    toolName: text("tool_name").notNull(),
    inputHash: text("input_hash").notNull(),
    outcome: text("outcome").notNull(),
    latencyMs: integer("latency_ms").notNull(),
    scopes: text("scopes").array().notNull().default([]),
    errorCode: text("error_code"),
    metadata: jsonb("metadata").notNull().default({}),
  },
  (table) => ({
    byToolTime: index("mcp_audit_log_tool_created_idx").on(table.toolName, table.createdAt),
    byRequest: index("mcp_audit_log_request_idx").on(table.requestId),
  }),
);

export type DbTaskRow = typeof task.$inferSelect;
export type DbAuditLogRow = typeof mcpAuditLog.$inferSelect;
