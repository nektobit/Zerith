import { handleQueryRequest } from "@rocicorp/zero/server";
import { Hono } from "hono";

import { appendAuditRecord } from "../../audit/audit";
import { resolveAuthContext } from "../../auth/auth";
import { db } from "../../db/client";
import { toErrorShape } from "@zerith/sync-kit";
import { schema } from "../../zero/schema";
import { resolveNamedQuery } from "../../zero/queries";

export function createZeroQueryRouter(): Hono {
  const router = new Hono();

  router.post("/", async (c) => {
    const auth = resolveAuthContext(c.req.raw);
    const startedAt = Date.now();

    try {
      const response = await handleQueryRequest(
        (name, args) => resolveNamedQuery(name, args, { auth }),
        schema,
        c.req.raw,
      );

      await appendAuditRecord(db, {
        requestId: auth.requestId,
        actorType: "user",
        actorId: auth.userId,
        toolName: "zero.query",
        scopes: [...auth.scopes],
        input: { method: "query" },
        outcome: "ok",
        latencyMs: Date.now() - startedAt,
      });

      return c.json(response);
    } catch (error) {
      await appendAuditRecord(db, {
        requestId: auth.requestId,
        actorType: "user",
        actorId: auth.userId,
        toolName: "zero.query",
        scopes: [...auth.scopes],
        input: { method: "query" },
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
