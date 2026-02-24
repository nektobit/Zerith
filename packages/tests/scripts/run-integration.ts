import { spawn, type ChildProcess } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

function run(
  command: string,
  args: string[],
  cwd: string,
  env?: Record<string, string | undefined>,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      stdio: "inherit",
      shell: true,
      env: env ? { ...process.env, ...env } : process.env,
    });

    child.on("exit", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${command} ${args.join(" ")} failed with code ${code ?? -1}`));
      }
    });
  });
}

async function waitFor(url: string, timeoutMs: number): Promise<void> {
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    try {
      const response = await fetch(url);
      if (response.ok) {
        return;
      }
    } catch {
      // keep retrying
    }

    await new Promise((resolve) => setTimeout(resolve, 800));
  }

  throw new Error(`Timed out waiting for ${url}`);
}

async function main(): Promise<void> {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
  const randomOffset = Math.floor(Math.random() * 400);
  const serverPort = 3300 + randomOffset;
  const mcpPort = 3800 + randomOffset;
  const dbPort = 55432 + randomOffset;
  const zeroCachePort = 54848 + randomOffset;
  const env = {
    ZERO_UPSTREAM_DB: `postgres://postgres:postgres@localhost:${dbPort}/zerith`,
    SERVER_PORT: String(serverPort),
    MCP_PORT: String(mcpPort),
    ZERO_CACHE_URL: `http://localhost:${zeroCachePort}`,
    TEST_MCP_URL: `http://localhost:${mcpPort}/mcp`,
    TEST_SERVER_URL: `http://localhost:${serverPort}`,
    TEST_SERVER_PORT: String(serverPort),
    TEST_DB_PORT: String(dbPort),
    TEST_ZERO_CACHE_PORT: String(zeroCachePort),
  };

  let server: ChildProcess | null = null;
  let mcp: ChildProcess | null = null;

  try {
    await run("docker", ["compose", "-f", "packages/tests/docker-compose.test.yml", "up", "-d"], repoRoot, env);
    await run("npx", ["drizzle-kit", "migrate", "--config", "packages/server/drizzle.config.ts"], repoRoot, env);

    server = spawn("bun", ["src/index.ts"], {
      cwd: `${repoRoot}/packages/server`,
      stdio: "inherit",
      shell: true,
      env: { ...process.env, ...env },
    });

    mcp = spawn("bun", ["src/index.ts"], {
      cwd: `${repoRoot}/packages/mcp`,
      stdio: "inherit",
      shell: true,
      env: { ...process.env, ...env },
    });

    await waitFor(`http://localhost:${serverPort}/health`, 20_000);
    await waitFor(`http://localhost:${mcpPort}/health`, 20_000);

    await run("npx", ["vitest", "run", "--config", "packages/tests/vitest.config.ts"], repoRoot, env);
  } finally {
    if (server) {
      server.kill();
    }
    if (mcp) {
      mcp.kill();
    }
    await run("docker", ["compose", "-f", "packages/tests/docker-compose.test.yml", "down", "-v"], repoRoot, env);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
