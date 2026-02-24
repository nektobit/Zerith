import "dotenv/config";

import { Hono } from "hono";

import { createZeroMutateRouter } from "./routes/zero/mutate";
import { createZeroQueryRouter } from "./routes/zero/query";

const port = Number(process.env.SERVER_PORT ?? 3000);

const app = new Hono();

app.get("/health", (c) => c.json({ ok: true }));
app.route("/zero/query", createZeroQueryRouter());
app.route("/zero/mutate", createZeroMutateRouter());

export type ServerApp = typeof app;
export { app };

Bun.serve({
  fetch: app.fetch,
  port,
});

console.log(`server listening on http://localhost:${port}`);
