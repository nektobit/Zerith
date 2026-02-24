# Zerith Local-First Framework Skeleton

AI-friendly local-first fullstack monorepo with:
- Bun runtime services (`packages/server`, `packages/mcp`)
- Postgres authoritative storage
- Zero query/mutate sync endpoints
- Vue client using Zero local datastore
- Secure MCP data-plane with scoped tools/resources

> Contract rule: **Do not change protocol contracts without explicit instruction.**

## Monorepo packages

- `packages/server` - Hono API, Zero query/mutate endpoints, Drizzle schema, domain rules, audit writer.
- `packages/client` - Vue app, named queries/mutators, generated Zero schema.
- `packages/mcp` - MCP JSON-RPC server, tools/resources, policy enforcement.
- `packages/sync-kit` - framework core contracts, compatibility checks, idempotency and errors.
- `packages/tests` - integration invariants and dockerized test harness.

## Quickstart

1. Install dependencies:
```bash
npm install --workspaces
```

2. Copy environment file:
```bash
cp .env.example .env
```

3. Generate Zero schema from Drizzle schema and copy to client:
```bash
npx drizzle-zero generate --schema=packages/server/src/db/schema.ts --output=packages/server/src/zero/schema.ts
cp packages/server/src/zero/schema.ts packages/client/src/zero/schema.ts
```

4. Generate DB migrations:
```bash
npx drizzle-kit generate --config packages/server/drizzle.config.ts
```

5. Start docker services (Postgres + zero-cache):
```bash
docker compose up -d postgres zero-cache
```

6. Apply migrations:
```bash
npx drizzle-kit migrate --config packages/server/drizzle.config.ts
```

7. Start services (separate terminals):
```bash
bun --cwd packages/server src/index.ts
bun --cwd packages/mcp src/index.ts
bun --cwd packages/client run dev
```

8. Run typechecks:
```bash
npx tsc -p packages/sync-kit/tsconfig.json --noEmit
npx tsc -p packages/server/tsconfig.json --noEmit
npx tsc -p packages/mcp/tsconfig.json --noEmit
npx tsc -p packages/client/tsconfig.json --noEmit
npx tsc -p packages/tests/tsconfig.json --noEmit
```

9. Run integration tests (docker + server + mcp + vitest):
```bash
bun packages/tests/scripts/run-integration.ts
```

## Contracts

### Named queries and named mutators

Named queries:
- `tasks.list`
- `tasks.byId`

Named mutators:
- `task.create`
- `task.rename`
- `task.complete`

Zero server contract:
- `POST /zero/query` accepts only allow-listed named queries.
- `POST /zero/mutate` executes only allow-listed named mutators.

### MCP tools and scopes

Tools:
- `tasks.list` (`tasks:read`)
- `tasks.get` (`tasks:read`)
- `tasks.create` (`tasks:write`)
- `tasks.rename` (`tasks:write`)
- `tasks.complete` (`tasks:write`)
- `tasks.delete` (`tasks:admin`)
- `queries.runNamed` (`tasks:read`)
- `mutations.invoke` (`tasks:write`)
- `schema.describe` (`schema:read`)
- `audit.search` (`audit:read`)
- `auth.issueAgentToken` (`mcp:admin`)
- `sync.status` (`sync:ops`)

Resources:
- `app://schema/postgres`
- `app://schema/zero`
- `app://contracts/zero-endpoints`
- `app://security/scopes`
- `app://ops/sync-invariants`

## Framework evolution model

The reusable framework core is in `packages/sync-kit`:
- explicit contract versions (`kernel`, `zero`, `mcp`)
- compatibility checks (`checkKernelCompatibility`)
- stable extension points (`domain.module`, `auth.policy`, `mcp.tool`)
- shared idempotency/error primitives

This keeps domain custom code separate from kernel contracts and allows controlled core upgrades with minimal breaking changes.
