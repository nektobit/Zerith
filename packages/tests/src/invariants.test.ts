import { describe, expect, it } from "vitest";

type JsonRpcResponse<T> = {
  jsonrpc: "2.0";
  id: number;
  result?: T;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
};

async function callTool<T>(input: {
  tool: string;
  args: unknown;
  scopes: string;
  userId: string;
  agentId?: string;
}): Promise<JsonRpcResponse<{ structuredContent: T }>> {
  const response = await fetch(process.env.TEST_MCP_URL ?? "http://localhost:3310/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-app-scopes": input.scopes,
      "x-app-user-id": input.userId,
      "x-agent-id": input.agentId ?? "tests-agent",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: input.tool,
        arguments: input.args,
      },
    }),
  });

  return response.json();
}

describe("sync invariants", () => {
  it("idempotency: duplicate clientId does not duplicate side-effects", async () => {
    const userId = `idempotency-${crypto.randomUUID()}`;
    const clientId = crypto.randomUUID();

    const first = await callTool<{ task: { id: string } }>({
      tool: "tasks.create",
      args: {
        title: "idem-task",
        clientId,
      },
      scopes: "tasks:write,tasks:read",
      userId,
    });

    const second = await callTool<{ task: { id: string } }>({
      tool: "tasks.create",
      args: {
        title: "idem-task",
        clientId,
      },
      scopes: "tasks:write,tasks:read",
      userId,
    });

    expect(first.error).toBeUndefined();
    expect(second.error).toBeUndefined();
    expect(first.result?.structuredContent.task.id).toBe(second.result?.structuredContent.task.id);

    const listed = await callTool<{ items: Array<{ id: string }> }>({
      tool: "tasks.list",
      args: {
        status: "all",
        limit: 200,
        cursor: null,
      },
      scopes: "tasks:read",
      userId,
    });

    expect(listed.error).toBeUndefined();
    const matching = (listed.result?.structuredContent.items ?? []).filter(
      (row) => row.id === first.result?.structuredContent.task.id,
    );
    expect(matching.length).toBe(1);
  });

  it("permissions: missing scopes are denied and audited", async () => {
    const userId = `perm-${crypto.randomUUID()}`;

    const denied = await callTool({
      tool: "tasks.create",
      args: {
        title: "denied-task",
        clientId: crypto.randomUUID(),
      },
      scopes: "tasks:read",
      userId,
    });

    expect(denied.error).toBeDefined();

    const audits = await callTool<{ events: Array<{ toolName: string; outcome: string }> }>({
      tool: "audit.search",
      args: {
        tool: "tasks.create",
        fromTs: null,
        toTs: null,
        limit: 25,
      },
      scopes: "audit:read",
      userId,
    });

    expect(audits.error).toBeUndefined();
    expect((audits.result?.structuredContent.events ?? []).some((event) => event.outcome === "error")).toBe(true);
  });

  it("offline simulation: local queued mutation converges and is visible to second client", async () => {
    const userId = `offline-${crypto.randomUUID()}`;
    const pending = {
      name: "task.create",
      args: {
        title: "offline-task",
      },
      clientId: crypto.randomUUID(),
    };

    // Simulate reconnect by replaying queued local operation.
    const replay = await callTool({
      tool: "mutations.invoke",
      args: pending,
      scopes: "tasks:write,tasks:read",
      userId,
      agentId: "client-a",
    });

    expect(replay.error).toBeUndefined();

    const secondClientView = await callTool<{ items: Array<{ title: string }> }>({
      tool: "tasks.list",
      args: {
        status: "all",
        limit: 200,
        cursor: null,
      },
      scopes: "tasks:read",
      userId,
      agentId: "client-b",
    });

    expect(secondClientView.error).toBeUndefined();
    expect((secondClientView.result?.structuredContent.items ?? []).some((row) => row.title === "offline-task")).toBe(
      true,
    );
  });

  it("query gate: arbitrary query execution is impossible", async () => {
    const userId = `query-gate-${crypto.randomUUID()}`;

    const rejected = await callTool({
      tool: "queries.runNamed",
      args: {
        name: "DROP TABLE task",
        args: {},
      },
      scopes: "tasks:read",
      userId,
    });

    expect(rejected.error).toBeDefined();
  });
});

