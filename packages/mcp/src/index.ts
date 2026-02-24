import "dotenv/config";

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { Hono } from "hono";
import postgres from "postgres";
import {
  executeIdempotent,
  type IdempotencyRecord,
  type IdempotencyRepository,
  mcpResourceUris,
  mcpToolNames,
  mutatorArgsSchemas,
  queryArgsSchemas,
  SCOPE_SET,
  type Scope,
  toErrorShape,
  ValidationFailedError,
} from "@zerith/sync-kit";
import { z } from "zod";

import {
  enforcePayloadLimit,
  enforceRateLimit,
  enforceScopes,
  MCP_PROTOCOL_VERSION,
  parseScopes,
  TOOL_MANIFEST_CHECKSUM,
  TOOL_MANIFEST_VERSION,
} from "./policy";

const mcpPort = Number(process.env.MCP_PORT ?? 3010);
const databaseUrl = process.env.DATABASE_URL ?? process.env.ZERO_UPSTREAM_DB ?? "postgres://postgres:postgres@localhost:5432/zerith";
const scopeHeader = process.env.APP_SCOPE_HEADER ?? "x-app-scopes";
const requestIdHeader = process.env.APP_REQUEST_ID_HEADER ?? "x-request-id";
const userHeader = "x-app-user-id";
const agentHeader = "x-agent-id";

const sql = postgres(databaseUrl, {
  prepare: false,
  max: 10,
});

type JsonRpcId = string | number | null;

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: JsonRpcId;
  method: string;
  params?: unknown;
}

interface RequestAuth {
  requestId: string;
  userId: string;
  agentId: string;
  scopes: ReadonlySet<Scope>;
}

interface ToolContext {
  auth: RequestAuth;
}

interface ToolDefinition<Input, Output> {
  name: string;
  description: string;
  requiredScopes: Scope[];
  rateLimitPerSecond: number;
  maxPayloadBytes: number;
  inputSchema: z.ZodType<Input>;
  outputSchema: z.ZodType<Output>;
  inputJsonSchema: Record<string, unknown>;
  outputJsonSchema: Record<string, unknown>;
  handler: (ctx: ToolContext, args: Input) => Promise<Output>;
}

const taskSchema = z.object({
  id: z.string(),
  title: z.string(),
  done: z.boolean(),
  updatedAt: z.string(),
});

const taskRowSchema = z.object({
  id: z.string(),
  user_id: z.string(),
  title: z.string(),
  done: z.boolean(),
  updated_at: z.coerce.date(),
});

function toTaskOutput(row: z.infer<typeof taskRowSchema>) {
  return {
    id: row.id,
    title: row.title,
    done: row.done,
    updatedAt: row.updated_at.toISOString(),
  };
}

function parseRequestAuth(request: Request): RequestAuth {
  return {
    requestId: request.headers.get(requestIdHeader) ?? crypto.randomUUID(),
    userId: request.headers.get(userHeader) ?? process.env.APP_USER_ID ?? "anon",
    agentId: request.headers.get(agentHeader) ?? "mcp-agent",
    scopes: parseScopes(request.headers.get(scopeHeader)),
  };
}

function sha256(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

async function auditToolCall(input: {
  auth: RequestAuth;
  toolName: string;
  args: unknown;
  outcome: "ok" | "error";
  latencyMs: number;
  errorCode?: string;
}) {
  await sql`
    insert into mcp_audit_log (
      request_id,
      actor_type,
      actor_id,
      tool_name,
      input_hash,
      outcome,
      latency_ms,
      scopes,
      error_code,
      metadata
    )
    values (
      ${input.auth.requestId},
      ${"agent"},
      ${input.auth.agentId},
      ${input.toolName},
      ${sha256(JSON.stringify(input.args ?? null))},
      ${input.outcome},
      ${input.latencyMs},
      ${[...input.auth.scopes]},
      ${input.errorCode ?? null},
      ${JSON.stringify({ manifestVersion: TOOL_MANIFEST_VERSION })}::jsonb
    )
  `;
}

function idempotencyRepository<T>(): IdempotencyRepository<T> {
  return {
    async find(userId: string, actionKey: string, clientId: string): Promise<IdempotencyRecord<T> | null> {
      const rows = await sql<
        {
          user_id: string;
          action_key: string;
          client_id: string;
          response_json: T;
          created_at: Date;
          expires_at: Date;
        }[]
      >`
        select user_id, action_key, client_id, response_json, created_at, expires_at
        from request_dedup
        where user_id = ${userId}
          and action_key = ${actionKey}
          and client_id = ${clientId}
          and expires_at > now()
        limit 1
      `;

      const row = rows[0];
      if (!row) {
        return null;
      }

      return {
        userId: row.user_id,
        actionKey: row.action_key,
        clientId: row.client_id,
        response:
          typeof row.response_json === "string"
            ? (JSON.parse(row.response_json) as T)
            : row.response_json,
        createdAt: row.created_at,
        expiresAt: row.expires_at,
      };
    },
    async save(record: IdempotencyRecord<T>): Promise<void> {
      await sql`
        insert into request_dedup (user_id, action_key, client_id, response_json, created_at, expires_at)
        values (
          ${record.userId},
          ${record.actionKey},
          ${record.clientId},
          ${JSON.stringify(record.response)}::jsonb,
          ${record.createdAt},
          ${record.expiresAt}
        )
        on conflict (user_id, action_key, client_id) do nothing
      `;
    },
  };
}

async function listTasks(userId: string, input: z.infer<typeof queryArgsSchemas["tasks.list"]>) {
  const rows = await sql<
    {
      id: string;
      user_id: string;
      title: string;
      done: boolean;
      updated_at: Date;
    }[]
  >`
    select id, user_id, title, done, updated_at
    from task
    where user_id = ${userId}
      and deleted = false
    order by updated_at desc
    limit ${input.limit}
  `;

  const filtered =
    input.status === "all" ? rows : rows.filter((r) => (input.status === "done" ? r.done : !r.done));

  return {
    items: filtered.map((row) => toTaskOutput(taskRowSchema.parse(row))),
    nextCursor: null,
  };
}

async function getTask(userId: string, id: string) {
  const rows = await sql<
    {
      id: string;
      user_id: string;
      title: string;
      done: boolean;
      updated_at: Date;
    }[]
  >`
    select id, user_id, title, done, updated_at
    from task
    where user_id = ${userId}
      and id = ${id}
      and deleted = false
    limit 1
  `;

  const row = rows[0];
  return row ? toTaskOutput(taskRowSchema.parse(row)) : null;
}

async function createTaskWithDedup(userId: string, title: string, clientId: string) {
  const result = await executeIdempotent({
    repository: idempotencyRepository<{ task: z.infer<typeof taskSchema> }>(),
    userId,
    actionKey: "tasks.create",
    clientId,
    run: async () => {
      const rows = await sql<
        {
          id: string;
          user_id: string;
          title: string;
          done: boolean;
          updated_at: Date;
        }[]
      >`
        insert into task (id, user_id, title, done, deleted, created_at, updated_at)
        values (${crypto.randomUUID()}, ${userId}, ${title.trim()}, false, false, now(), now())
        returning id, user_id, title, done, updated_at
      `;

      const row = rows[0];
      if (!row) {
        throw new ValidationFailedError("Task create failed");
      }

      return {
        task: toTaskOutput(taskRowSchema.parse(row)),
      };
    },
  });

  return result.value;
}

async function renameTaskWithDedup(userId: string, id: string, title: string, clientId: string) {
  const result = await executeIdempotent({
    repository: idempotencyRepository<{ ok: true }>(),
    userId,
    actionKey: "tasks.rename",
    clientId,
    run: async () => {
      const rows = await sql<{ id: string }[]>`
        update task
        set title = ${title.trim()}, updated_at = now()
        where id = ${id}
          and user_id = ${userId}
          and deleted = false
        returning id
      `;

      if (!rows[0]) {
        throw new ValidationFailedError(`Task not found: ${id}`);
      }

      return { ok: true as const };
    },
  });

  return result.value;
}

async function completeTaskWithDedup(userId: string, id: string, done: boolean, clientId: string) {
  const result = await executeIdempotent({
    repository: idempotencyRepository<{ ok: true }>(),
    userId,
    actionKey: "tasks.complete",
    clientId,
    run: async () => {
      const rows = await sql<{ id: string }[]>`
        update task
        set done = ${done}, updated_at = now()
        where id = ${id}
          and user_id = ${userId}
          and deleted = false
        returning id
      `;

      if (!rows[0]) {
        throw new ValidationFailedError(`Task not found: ${id}`);
      }

      return { ok: true as const };
    },
  });

  return result.value;
}

async function deleteTaskWithDedup(userId: string, id: string, clientId: string) {
  const result = await executeIdempotent({
    repository: idempotencyRepository<{ ok: true }>(),
    userId,
    actionKey: "tasks.delete",
    clientId,
    run: async () => {
      const rows = await sql<{ id: string }[]>`
        update task
        set deleted = true, updated_at = now()
        where id = ${id}
          and user_id = ${userId}
        returning id
      `;

      if (!rows[0]) {
        throw new ValidationFailedError(`Task not found: ${id}`);
      }

      return { ok: true as const };
    },
  });

  return result.value;
}
const tools = {
  "tasks.list": {
    name: "tasks.list",
    description: "List task items with optional status filter.",
    requiredScopes: ["tasks:read"],
    rateLimitPerSecond: 20,
    maxPayloadBytes: 8 * 1024,
    inputSchema: queryArgsSchemas["tasks.list"],
    outputSchema: z.object({ items: z.array(taskSchema), nextCursor: z.string().nullable() }),
    inputJsonSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["open", "done", "all"] },
        limit: { type: "integer", minimum: 1, maximum: 200 },
        cursor: { type: ["string", "null"] },
      },
      required: ["status", "limit", "cursor"],
      additionalProperties: false,
    },
    outputJsonSchema: {
      type: "object",
      properties: { items: { type: "array" }, nextCursor: { type: ["string", "null"] } },
      required: ["items", "nextCursor"],
      additionalProperties: false,
    },
    handler: async ({ auth }: ToolContext, args: z.infer<typeof queryArgsSchemas["tasks.list"]>) => listTasks(auth.userId, args),
  },
  "tasks.get": {
    name: "tasks.get",
    description: "Get a single task by id.",
    requiredScopes: ["tasks:read"],
    rateLimitPerSecond: 20,
    maxPayloadBytes: 4 * 1024,
    inputSchema: z.object({ id: z.string().min(1) }),
    outputSchema: z.object({ task: taskSchema.nullable() }),
    inputJsonSchema: {
      type: "object",
      properties: { id: { type: "string", minLength: 1 } },
      required: ["id"],
      additionalProperties: false,
    },
    outputJsonSchema: {
      type: "object",
      properties: { task: { type: ["object", "null"] } },
      required: ["task"],
      additionalProperties: false,
    },
    handler: async ({ auth }: ToolContext, args: { id: string }) => ({ task: await getTask(auth.userId, args.id) }),
  },
  "tasks.create": {
    name: "tasks.create",
    description: "Create a task with idempotency via clientId.",
    requiredScopes: ["tasks:write"],
    rateLimitPerSecond: 10,
    maxPayloadBytes: 4 * 1024,
    inputSchema: mutatorArgsSchemas["task.create"],
    outputSchema: z.object({ task: taskSchema }),
    inputJsonSchema: {
      type: "object",
      properties: {
        title: { type: "string", minLength: 1, maxLength: 200 },
        clientId: { type: "string", minLength: 8, maxLength: 128 },
      },
      required: ["title", "clientId"],
      additionalProperties: false,
    },
    outputJsonSchema: {
      type: "object",
      properties: { task: { type: "object" } },
      required: ["task"],
      additionalProperties: false,
    },
    handler: async ({ auth }: ToolContext, args: z.infer<typeof mutatorArgsSchemas["task.create"]>) =>
      createTaskWithDedup(auth.userId, args.title, args.clientId),
  },
  "tasks.rename": {
    name: "tasks.rename",
    description: "Rename a task by id.",
    requiredScopes: ["tasks:write"],
    rateLimitPerSecond: 10,
    maxPayloadBytes: 4 * 1024,
    inputSchema: mutatorArgsSchemas["task.rename"],
    outputSchema: z.object({ ok: z.literal(true) }),
    inputJsonSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        title: { type: "string", minLength: 1, maxLength: 200 },
        clientId: { type: "string", minLength: 8, maxLength: 128 },
      },
      required: ["id", "title", "clientId"],
      additionalProperties: false,
    },
    outputJsonSchema: {
      type: "object",
      properties: { ok: { type: "boolean", const: true } },
      required: ["ok"],
      additionalProperties: false,
    },
    handler: async ({ auth }: ToolContext, args: z.infer<typeof mutatorArgsSchemas["task.rename"]>) =>
      renameTaskWithDedup(auth.userId, args.id, args.title, args.clientId),
  },
  "tasks.complete": {
    name: "tasks.complete",
    description: "Mark a task as complete or reopen it.",
    requiredScopes: ["tasks:write"],
    rateLimitPerSecond: 10,
    maxPayloadBytes: 4 * 1024,
    inputSchema: mutatorArgsSchemas["task.complete"],
    outputSchema: z.object({ ok: z.literal(true) }),
    inputJsonSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        done: { type: "boolean" },
        clientId: { type: "string", minLength: 8, maxLength: 128 },
      },
      required: ["id", "done", "clientId"],
      additionalProperties: false,
    },
    outputJsonSchema: {
      type: "object",
      properties: { ok: { type: "boolean", const: true } },
      required: ["ok"],
      additionalProperties: false,
    },
    handler: async ({ auth }: ToolContext, args: z.infer<typeof mutatorArgsSchemas["task.complete"]>) =>
      completeTaskWithDedup(auth.userId, args.id, args.done, args.clientId),
  },
  "tasks.delete": {
    name: "tasks.delete",
    description: "Soft-delete a task by id.",
    requiredScopes: ["tasks:admin"],
    rateLimitPerSecond: 5,
    maxPayloadBytes: 4 * 1024,
    inputSchema: z.object({ id: z.string().min(1), clientId: z.string().min(8).max(128) }),
    outputSchema: z.object({ ok: z.literal(true) }),
    inputJsonSchema: {
      type: "object",
      properties: {
        id: { type: "string", minLength: 1 },
        clientId: { type: "string", minLength: 8, maxLength: 128 },
      },
      required: ["id", "clientId"],
      additionalProperties: false,
    },
    outputJsonSchema: {
      type: "object",
      properties: { ok: { type: "boolean", const: true } },
      required: ["ok"],
      additionalProperties: false,
    },
    handler: async ({ auth }: ToolContext, args: { id: string; clientId: string }) =>
      deleteTaskWithDedup(auth.userId, args.id, args.clientId),
  },
  "queries.runNamed": {
    name: "queries.runNamed",
    description: "Execute only allow-listed named queries.",
    requiredScopes: ["tasks:read"],
    rateLimitPerSecond: 20,
    maxPayloadBytes: 16 * 1024,
    inputSchema: z.object({ name: z.enum(["tasks.list", "tasks.byId"]), args: z.record(z.unknown()) }),
    outputSchema: z.object({ rows: z.array(z.unknown()), meta: z.object({ cached: z.boolean() }) }),
    inputJsonSchema: {
      type: "object",
      properties: { name: { type: "string", enum: ["tasks.list", "tasks.byId"] }, args: { type: "object" } },
      required: ["name", "args"],
      additionalProperties: false,
    },
    outputJsonSchema: {
      type: "object",
      properties: { rows: { type: "array" }, meta: { type: "object" } },
      required: ["rows", "meta"],
      additionalProperties: false,
    },
    handler: async ({ auth }: ToolContext, args: { name: "tasks.list" | "tasks.byId"; args: Record<string, unknown> }) => {
      if (args.name === "tasks.list") {
        const parsed = queryArgsSchemas["tasks.list"].parse(args.args);
        const result = await listTasks(auth.userId, parsed);
        return { rows: result.items, meta: { cached: false } };
      }

      const parsed = queryArgsSchemas["tasks.byId"].parse(args.args);
      const task = await getTask(auth.userId, parsed.id);
      return { rows: task ? [task] : [], meta: { cached: false } };
    },
  },
  "mutations.invoke": {
    name: "mutations.invoke",
    description: "Execute only allow-listed named mutators.",
    requiredScopes: ["tasks:write"],
    rateLimitPerSecond: 10,
    maxPayloadBytes: 16 * 1024,
    inputSchema: z.object({
      name: z.enum(["task.create", "task.rename", "task.complete"]),
      args: z.record(z.unknown()),
      clientId: z.string().min(8).max(128),
    }),
    outputSchema: z.object({
      client: z.object({ type: z.enum(["ok", "error"]), message: z.string().optional() }),
      server: z.object({ type: z.enum(["ok", "error"]), message: z.string().optional() }),
    }),
    inputJsonSchema: {
      type: "object",
      properties: {
        name: { type: "string", enum: ["task.create", "task.rename", "task.complete"] },
        args: { type: "object" },
        clientId: { type: "string", minLength: 8, maxLength: 128 },
      },
      required: ["name", "args", "clientId"],
      additionalProperties: false,
    },
    outputJsonSchema: {
      type: "object",
      properties: { client: { type: "object" }, server: { type: "object" } },
      required: ["client", "server"],
      additionalProperties: false,
    },
    handler: async ({ auth }: ToolContext, args: { name: "task.create" | "task.rename" | "task.complete"; args: Record<string, unknown>; clientId: string }) => {
      if (args.name === "task.create") {
        const parsed = mutatorArgsSchemas["task.create"].parse({ ...args.args, clientId: args.clientId });
        await createTaskWithDedup(auth.userId, parsed.title, parsed.clientId);
      }
      if (args.name === "task.rename") {
        const parsed = mutatorArgsSchemas["task.rename"].parse({ ...args.args, clientId: args.clientId });
        await renameTaskWithDedup(auth.userId, parsed.id, parsed.title, parsed.clientId);
      }
      if (args.name === "task.complete") {
        const parsed = mutatorArgsSchemas["task.complete"].parse({ ...args.args, clientId: args.clientId });
        await completeTaskWithDedup(auth.userId, parsed.id, parsed.done, parsed.clientId);
      }
      return { client: { type: "ok" as const }, server: { type: "ok" as const } };
    },
  },
  "schema.describe": {
    name: "schema.describe",
    description: "Describe postgres schema and drizzle migration versions.",
    requiredScopes: ["schema:read"],
    rateLimitPerSecond: 2,
    maxPayloadBytes: 2 * 1024,
    inputSchema: z.object({}),
    outputSchema: z.object({ tables: z.array(z.object({ table: z.string(), column: z.string(), type: z.string(), nullable: z.string() })), drizzleMigrations: z.array(z.object({ id: z.number(), hash: z.string(), createdAt: z.string() })) }),
    inputJsonSchema: { type: "object", properties: {}, additionalProperties: false },
    outputJsonSchema: { type: "object", properties: { tables: { type: "array" }, drizzleMigrations: { type: "array" } }, required: ["tables", "drizzleMigrations"], additionalProperties: false },
    handler: async () => {
      const tableRows = await sql<{ table_name: string; column_name: string; data_type: string; is_nullable: string }[]>`
        select table_name, column_name, data_type, is_nullable
        from information_schema.columns
        where table_schema = 'public'
        order by table_name, ordinal_position
      `;

      let migrations: { id: number; hash: string; created_at: Date }[] = [];
      try {
        migrations = await sql`select id, hash, created_at from __drizzle_migrations order by id asc`;
      } catch {
        migrations = [];
      }

      return {
        tables: tableRows.map((row) => ({ table: row.table_name, column: row.column_name, type: row.data_type, nullable: row.is_nullable })),
        drizzleMigrations: migrations.map((row) => ({ id: row.id, hash: row.hash, createdAt: row.created_at.toISOString() })),
      };
    },
  },
  "audit.search": {
    name: "audit.search",
    description: "Search MCP audit log entries.",
    requiredScopes: ["audit:read"],
    rateLimitPerSecond: 5,
    maxPayloadBytes: 8 * 1024,
    inputSchema: z.object({ tool: z.string().nullable(), fromTs: z.number().int().nullable(), toTs: z.number().int().nullable(), limit: z.number().int().min(1).max(500) }),
    outputSchema: z.object({ events: z.array(z.object({ id: z.number(), createdAt: z.string(), requestId: z.string(), actorId: z.string(), toolName: z.string(), outcome: z.string(), latencyMs: z.number(), errorCode: z.string().nullable() })) }),
    inputJsonSchema: { type: "object", properties: { tool: { type: ["string", "null"] }, fromTs: { type: ["integer", "null"] }, toTs: { type: ["integer", "null"] }, limit: { type: "integer", minimum: 1, maximum: 500 } }, required: ["tool", "fromTs", "toTs", "limit"], additionalProperties: false },
    outputJsonSchema: { type: "object", properties: { events: { type: "array" } }, required: ["events"], additionalProperties: false },
    handler: async (_ctx: ToolContext, args: { tool: string | null; fromTs: number | null; toTs: number | null; limit: number }) => {
      const rows = await sql<{ id: number; created_at: Date; request_id: string; actor_id: string; tool_name: string; outcome: string; latency_ms: number; error_code: string | null }[]>`
        select id, created_at, request_id, actor_id, tool_name, outcome, latency_ms, error_code
        from mcp_audit_log
        where (${args.tool}::text is null or tool_name = ${args.tool})
          and (${args.fromTs}::bigint is null or (extract(epoch from created_at) * 1000) >= ${args.fromTs})
          and (${args.toTs}::bigint is null or (extract(epoch from created_at) * 1000) <= ${args.toTs})
        order by created_at desc
        limit ${args.limit}
      `;

      return {
        events: rows.map((row) => ({
          id: Number(row.id),
          createdAt: row.created_at.toISOString(),
          requestId: row.request_id,
          actorId: row.actor_id,
          toolName: row.tool_name,
          outcome: row.outcome,
          latencyMs: Number(row.latency_ms),
          errorCode: row.error_code,
        })),
      };
    },
  },
  "auth.issueAgentToken": {
    name: "auth.issueAgentToken",
    description: "Issue a short-lived agent token with explicit scopes.",
    requiredScopes: ["mcp:admin"],
    rateLimitPerSecond: 2,
    maxPayloadBytes: 4 * 1024,
    inputSchema: z.object({ userId: z.string().min(1), scopes: z.array(z.string()).min(1), ttlSeconds: z.number().int().min(60).max(3600) }),
    outputSchema: z.object({ token: z.string(), expiresAt: z.number().int() }),
    inputJsonSchema: { type: "object", properties: { userId: { type: "string" }, scopes: { type: "array", items: { type: "string" } }, ttlSeconds: { type: "integer", minimum: 60, maximum: 3600 } }, required: ["userId", "scopes", "ttlSeconds"], additionalProperties: false },
    outputJsonSchema: { type: "object", properties: { token: { type: "string" }, expiresAt: { type: "integer" } }, required: ["token", "expiresAt"], additionalProperties: false },
    handler: async (_ctx: ToolContext, args: { userId: string; scopes: string[]; ttlSeconds: number }) => {
      if (args.scopes.some((scope) => scope === "*")) {
        throw new ValidationFailedError("Wildcard scope is not allowed");
      }
      for (const scope of args.scopes) {
        if (!SCOPE_SET.has(scope as Scope)) {
          throw new ValidationFailedError(`Unknown scope: ${scope}`);
        }
      }
      const expiresAt = Math.floor(Date.now() / 1000) + args.ttlSeconds;
      const payload = { sub: args.userId, scopes: args.scopes, exp: expiresAt, iat: Math.floor(Date.now() / 1000) };
      const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
      const signature = sha256(`dev-secret:${body}`);
      return { token: `dev.${body}.${signature}`, expiresAt };
    },
  },
  "sync.status": {
    name: "sync.status",
    description: "Return sync service health and lag estimates.",
    requiredScopes: ["sync:ops"],
    rateLimitPerSecond: 2,
    maxPayloadBytes: 2 * 1024,
    inputSchema: z.object({}),
    outputSchema: z.object({ zeroCacheConnected: z.boolean(), lastReplicationLagMs: z.number(), activeClientGroups: z.number() }),
    inputJsonSchema: { type: "object", properties: {}, additionalProperties: false },
    outputJsonSchema: { type: "object", properties: { zeroCacheConnected: { type: "boolean" }, lastReplicationLagMs: { type: "number" }, activeClientGroups: { type: "number" } }, required: ["zeroCacheConnected", "lastReplicationLagMs", "activeClientGroups"], additionalProperties: false },
    handler: async () => {
      const response = await fetch(process.env.ZERO_CACHE_URL ?? "http://localhost:4848", { method: "GET" }).catch(() => null);
      const groups = await sql<{ count: number }[]>`select cast(count(distinct user_id) as int) as count from task where deleted = false`;
      return { zeroCacheConnected: Boolean(response), lastReplicationLagMs: 0, activeClientGroups: groups[0]?.count ?? 0 };
    },
  },
} as const satisfies Record<string, ToolDefinition<any, any>>;

const toolByName = new Map(Object.entries(tools));

const resources = {
  "app://schema/postgres": {
    uri: "app://schema/postgres",
    name: "Postgres schema",
    mimeType: "application/json",
    load: async () => {
      const columns = await sql<{ table_name: string; column_name: string; data_type: string; is_nullable: string }[]>`
        select table_name, column_name, data_type, is_nullable
        from information_schema.columns
        where table_schema = 'public'
        order by table_name, ordinal_position
      `;
      return JSON.stringify(columns, null, 2);
    },
  },
  "app://schema/zero": {
    uri: "app://schema/zero",
    name: "Zero schema",
    mimeType: "text/plain",
    load: async () => readFileSync(resolve(process.cwd(), "../client/src/zero/schema.ts"), "utf8"),
  },
  "app://contracts/zero-endpoints": {
    uri: "app://contracts/zero-endpoints",
    name: "Zero endpoint contracts",
    mimeType: "text/plain",
    load: async () =>
      [
        "POST /zero/query accepts only named query {name,args} requests and returns transformed ZQL payload.",
        "POST /zero/mutate accepts Zero push requests and executes only named mutators.",
        "Arbitrary ZQL or arbitrary mutator names are denied by design.",
      ].join("\n"),
  },
  "app://security/scopes": {
    uri: "app://security/scopes",
    name: "Scope mapping",
    mimeType: "application/json",
    load: async () =>
      JSON.stringify({ scopes: [...SCOPE_SET], tools: Object.values(tools).map((tool) => ({ name: tool.name, requiredScopes: tool.requiredScopes })) }, null, 2),
  },
  "app://ops/sync-invariants": {
    uri: "app://ops/sync-invariants",
    name: "Sync invariants",
    mimeType: "text/plain",
    load: async () =>
      [
        "1) Idempotency: repeated clientId must not duplicate side effects.",
        "2) Permission gate: tool call without scope must fail and be audited.",
        "3) Query gate: only allow-listed named queries execute.",
        "4) Mutator gate: only allow-listed named mutators execute.",
        "5) Offline replay: queued local operations converge after reconnect.",
      ].join("\n"),
  },
} as const;

const resourceByUri = new Map(Object.entries(resources));
const manifestPayload = {
  version: TOOL_MANIFEST_VERSION,
  tools: Object.values(tools).map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputJsonSchema,
    outputSchema: tool.outputJsonSchema,
    requiredScopes: tool.requiredScopes,
  })),
  resources: Object.values(resources).map((resource) => ({
    uri: resource.uri,
    name: resource.name,
    mimeType: resource.mimeType,
  })),
};

const runtimeChecksum = `sha256:${sha256(JSON.stringify(manifestPayload))}`;
if (runtimeChecksum !== TOOL_MANIFEST_CHECKSUM) {
  console.warn(`manifest checksum mismatch: expected ${TOOL_MANIFEST_CHECKSUM}, got ${runtimeChecksum}`);
}

function jsonRpcOk(id: JsonRpcId, result: unknown) {
  return {
    jsonrpc: "2.0" as const,
    id,
    result,
  };
}

function jsonRpcError(id: JsonRpcId, code: number, message: string, data?: unknown) {
  return {
    jsonrpc: "2.0" as const,
    id,
    error: { code, message, data },
  };
}

const requestSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number(), z.null()]),
  method: z.string().min(1),
  params: z.unknown().optional(),
});

const app = new Hono();

app.get("/health", (c) => c.json({ ok: true, manifestChecksum: TOOL_MANIFEST_CHECKSUM }));

app.post("/mcp", async (c) => {
  const raw = await c.req.text();
  const bytes = Buffer.byteLength(raw, "utf8");

  try {
    enforcePayloadLimit(bytes);
  } catch (error) {
    return c.json(jsonRpcError(null, -32600, "Invalid request", toErrorShape(error)), 400);
  }

  let parsedRequest: JsonRpcRequest;
  try {
    parsedRequest = requestSchema.parse(JSON.parse(raw));
  } catch (error) {
    return c.json(jsonRpcError(null, -32700, "Parse error", toErrorShape(error)), 400);
  }

  const auth = parseRequestAuth(c.req.raw);

  if (parsedRequest.method === "initialize") {
    return c.json(
      jsonRpcOk(parsedRequest.id, {
        protocolVersion: MCP_PROTOCOL_VERSION,
        serverInfo: { name: "zerith-mcp", version: TOOL_MANIFEST_VERSION },
        capabilities: { tools: {}, resources: {} },
        manifestChecksum: TOOL_MANIFEST_CHECKSUM,
      }),
    );
  }

  if (parsedRequest.method === "tools/list") {
    return c.json(
      jsonRpcOk(parsedRequest.id, {
        tools: Object.values(tools).map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputJsonSchema,
        })),
      }),
    );
  }

  if (parsedRequest.method === "resources/list") {
    return c.json(
      jsonRpcOk(parsedRequest.id, {
        resources: Object.values(resources).map((resource) => ({
          uri: resource.uri,
          name: resource.name,
          mimeType: resource.mimeType,
        })),
      }),
    );
  }

  if (parsedRequest.method === "resources/read") {
    const paramsSchema = z.object({ uri: z.string().min(1) });
    const params = paramsSchema.safeParse(parsedRequest.params ?? {});
    if (!params.success) {
      return c.json(jsonRpcError(parsedRequest.id, -32602, "Invalid params", params.error.flatten()), 400);
    }

    const resource = resourceByUri.get(params.data.uri);
    if (!resource) {
      return c.json(jsonRpcError(parsedRequest.id, -32602, "Unknown resource URI"), 404);
    }

    return c.json(
      jsonRpcOk(parsedRequest.id, {
        contents: [{ uri: resource.uri, mimeType: resource.mimeType, text: await resource.load() }],
      }),
    );
  }

  if (parsedRequest.method === "tools/call") {
    const paramsSchema = z.object({ name: z.string().min(1), arguments: z.unknown().default({}) });
    const params = paramsSchema.safeParse(parsedRequest.params ?? {});
    if (!params.success) {
      return c.json(jsonRpcError(parsedRequest.id, -32602, "Invalid params", params.error.flatten()), 400);
    }

    const tool = toolByName.get(params.data.name);
    if (!tool) {
      return c.json(jsonRpcError(parsedRequest.id, -32602, `Unknown tool: ${params.data.name}`), 404);
    }

    const startedAt = Date.now();

    try {
      enforcePayloadLimit(Buffer.byteLength(JSON.stringify(params.data.arguments), "utf8"), tool.maxPayloadBytes);
      enforceScopes({ agentId: auth.agentId, scopes: auth.scopes }, tool.requiredScopes);
      enforceRateLimit({ agentId: auth.agentId, toolName: tool.name, maxPerWindow: tool.rateLimitPerSecond });

      const input = (tool.inputSchema as z.ZodTypeAny).parse(params.data.arguments);
      const output = (tool.outputSchema as z.ZodTypeAny).parse(await (tool.handler as any)({ auth }, input));

      await auditToolCall({
        auth,
        toolName: tool.name,
        args: input,
        outcome: "ok",
        latencyMs: Date.now() - startedAt,
      });

      return c.json(
        jsonRpcOk(parsedRequest.id, {
          content: [{ type: "text", text: JSON.stringify(output) }],
          structuredContent: output,
        }),
      );
    } catch (error) {
      const shaped = toErrorShape(error);
      await auditToolCall({
        auth,
        toolName: tool.name,
        args: params.data.arguments,
        outcome: "error",
        latencyMs: Date.now() - startedAt,
        errorCode: shaped.code,
      });
      return c.json(jsonRpcError(parsedRequest.id, -32000, shaped.message, shaped), 400);
    }
  }

  return c.json(jsonRpcError(parsedRequest.id, -32601, `Method not found: ${parsedRequest.method}`), 404);
});

Bun.serve({ fetch: app.fetch, port: mcpPort });

console.log(`mcp listening on http://localhost:${mcpPort}/mcp`);
console.log(`tool names: ${mcpToolNames.join(", ")}`);
console.log(`resource uris: ${mcpResourceUris.join(", ")}`);

