import { createBuilder, defineQueries, defineQuery } from "@rocicorp/zero";
import { mustGetQuery } from "@rocicorp/zero";
import { queryArgsSchemas, ValidationFailedError } from "@zerith/sync-kit";

import { authorize } from "../domain/permissions";
import { schema } from "./schema";
import type { ZeroRouteContext } from "./context";

const zql = createBuilder(schema);

export const namedQueries = defineQueries({
  tasks: {
    list: defineQuery(queryArgsSchemas["tasks.list"], ({ args, ctx }: { args: { status: "open" | "done" | "all"; limit: number; cursor: string | null }; ctx: ZeroRouteContext }) => {
      authorize(ctx.auth, "task.read");

      // Cursor is intentionally reserved for future pagination upgrades.
      void args.cursor;

      let query = zql.task.where("userId", ctx.auth.userId).where("deleted", false);
      if (args.status === "open") {
        query = query.where("done", false);
      }
      if (args.status === "done") {
        query = query.where("done", true);
      }

      return query.orderBy("updatedAt", "desc").limit(args.limit);
    }),
    byId: defineQuery(
      queryArgsSchemas["tasks.byId"],
      ({ args, ctx }: { args: { id: string }; ctx: ZeroRouteContext }) => {
        authorize(ctx.auth, "task.read");

        return zql.task
          .where("userId", ctx.auth.userId)
          .where("id", args.id)
          .where("deleted", false)
          .one();
      },
    ),
  },
});

export function resolveNamedQuery(name: string, rawArgs: unknown, ctx: ZeroRouteContext) {
  const query = mustGetQuery(namedQueries, name);
  try {
    return query.fn({ args: rawArgs as never, ctx });
  } catch (error) {
    throw new ValidationFailedError(`Unable to resolve named query: ${name}`, { cause: error });
  }
}
