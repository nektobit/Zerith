import { PushProcessor } from "@rocicorp/zero/server";
import { zeroDrizzle } from "@rocicorp/zero/server/adapters/drizzle";
import { Hono } from "hono";
import { toErrorShape } from "@zerith/sync-kit";

import { appendAuditRecord } from "../../audit/audit";
import { resolveAuthContext } from "../../auth/auth";
import { db } from "../../db/client";
import { namedMutators } from "../../zero/mutators";
import { schema } from "../../zero/schema";

const zqlDatabase = zeroDrizzle(schema, db);

export function createZeroMutateRouter(): Hono {
  const router = new Hono();

  router.post("/", async (c) => {
    const auth = resolveAuthContext(c.req.raw);
    const startedAt = Date.now();

    const processor = new PushProcessor(zqlDatabase, { auth });

    try {
      const response = await processor.process(namedMutators, c.req.raw);

      await appendAuditRecord(db, {
        requestId: auth.requestId,
        actorType: "user",
        actorId: auth.userId,
        toolName: "zero.mutate",
        scopes: [...auth.scopes],
        input: { method: "mutate" },
        outcome: "ok",
        latencyMs: Date.now() - startedAt,
      });

      return c.json(response);
    } catch (error) {
      await appendAuditRecord(db, {
        requestId: auth.requestId,
        actorType: "user",
        actorId: auth.userId,
        toolName: "zero.mutate",
        scopes: [...auth.scopes],
        input: { method: "mutate" },
        outcome: "error",
        latencyMs: Date.now() - startedAt,
        errorCode: toErrorShape(error).code,
      });

      return c.json(
        {
          error: toErrorShape(error),
        },
        400,
      );
    }
  });

  return router;
}
