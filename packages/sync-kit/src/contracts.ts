import { z } from "zod";

// Contract versions are intentionally explicit and immutable between minor releases.
export const KERNEL_CONTRACT_VERSION = "1.0.0" as const;
export const ZERO_CONTRACT_VERSION = "1.0.0" as const;
export const MCP_CONTRACT_VERSION = "1.0.0" as const;

export type Scope =
  | "tasks:read"
  | "tasks:write"
  | "tasks:admin"
  | "audit:read"
  | "schema:read"
  | "sync:ops"
  | "mcp:admin";

export const SCOPE_SET: ReadonlySet<Scope> = new Set<Scope>([
  "tasks:read",
  "tasks:write",
  "tasks:admin",
  "audit:read",
  "schema:read",
  "sync:ops",
  "mcp:admin",
]);

export const taskSchema = z.object({
  id: z.string(),
  userId: z.string(),
  title: z.string(),
  done: z.boolean(),
  deleted: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type Task = z.infer<typeof taskSchema>;

export const namedQuerySchema = z.enum(["tasks.list", "tasks.byId"]);
export type NamedQueryName = z.infer<typeof namedQuerySchema>;

export const namedMutatorSchema = z.enum([
  "task.create",
  "task.rename",
  "task.complete",
]);
export type NamedMutatorName = z.infer<typeof namedMutatorSchema>;

export const queryArgsSchemas = {
  "tasks.list": z.object({
    status: z.enum(["open", "done", "all"]).default("all"),
    limit: z.number().int().min(1).max(200).default(50),
    cursor: z.string().nullable().default(null),
  }),
  "tasks.byId": z.object({
    id: z.string().min(1),
  }),
} as const;

export type QueryArgsByName = {
  [K in keyof typeof queryArgsSchemas]: z.infer<(typeof queryArgsSchemas)[K]>;
};

export const mutatorArgsSchemas = {
  "task.create": z.object({
    title: z.string().min(1).max(200),
    clientId: z.string().min(8).max(128),
  }),
  "task.rename": z.object({
    id: z.string().min(1),
    title: z.string().min(1).max(200),
    clientId: z.string().min(8).max(128),
  }),
  "task.complete": z.object({
    id: z.string().min(1),
    done: z.boolean(),
    clientId: z.string().min(8).max(128),
  }),
} as const;

export type MutatorArgsByName = {
  [K in keyof typeof mutatorArgsSchemas]: z.infer<(typeof mutatorArgsSchemas)[K]>;
};

export const mcpToolNames = [
  "tasks.list",
  "tasks.get",
  "tasks.create",
  "tasks.rename",
  "tasks.complete",
  "tasks.delete",
  "queries.runNamed",
  "mutations.invoke",
  "schema.describe",
  "audit.search",
  "auth.issueAgentToken",
  "sync.status",
] as const;

export type McpToolName = (typeof mcpToolNames)[number];

export const mcpResourceUris = [
  "app://schema/postgres",
  "app://schema/zero",
  "app://contracts/zero-endpoints",
  "app://security/scopes",
  "app://ops/sync-invariants",
] as const;

export type McpResourceUri = (typeof mcpResourceUris)[number];

export interface KernelExtensionPoint {
  id: string;
  contractVersion: string;
  description: string;
}

export interface FrameworkManifest {
  frameworkName: string;
  frameworkVersion: string;
  kernelContractVersion: string;
  zeroContractVersion: string;
  mcpContractVersion: string;
  extensionPoints: KernelExtensionPoint[];
}

export const frameworkManifest: FrameworkManifest = {
  frameworkName: "zerith-localfirst-core",
  frameworkVersion: "0.1.0",
  kernelContractVersion: KERNEL_CONTRACT_VERSION,
  zeroContractVersion: ZERO_CONTRACT_VERSION,
  mcpContractVersion: MCP_CONTRACT_VERSION,
  extensionPoints: [
    {
      id: "domain.module",
      contractVersion: "1.0.0",
      description: "Register a domain module with named queries and mutators.",
    },
    {
      id: "auth.policy",
      contractVersion: "1.0.0",
      description: "Override authorization and scope mapping decisions.",
    },
    {
      id: "mcp.tool",
      contractVersion: "1.0.0",
      description: "Register additional MCP tools without modifying kernel code.",
    },
  ],
};
