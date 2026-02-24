import { defineMutator, defineMutators } from "@rocicorp/zero";
import { mutatorArgsSchemas, ValidationFailedError } from "@zerith/sync-kit";

import { authorize } from "../domain/permissions";
import { validateTaskTitle } from "../domain/task";
import { createBuilder } from "@rocicorp/zero";
import { schema } from "./schema";
import type { ZeroRouteContext } from "./context";

const createMutator = defineMutator;
const zql = createBuilder(schema);

export const namedMutators = defineMutators({
  task: {
    create: createMutator(
      mutatorArgsSchemas["task.create"],
      async ({ args, ctx, tx }: { args: { title: string; clientId: string }; ctx: ZeroRouteContext; tx: any }) => {
        authorize(ctx.auth, "task.create");
        validateTaskTitle(args.title);

        await tx.mutate.task.insert({
          id: crypto.randomUUID(),
          userId: ctx.auth.userId,
          title: args.title.trim(),
          done: false,
          deleted: false,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        });
      },
    ),
    rename: createMutator(
      mutatorArgsSchemas["task.rename"],
      async ({ args, ctx, tx }: { args: { id: string; title: string; clientId: string }; ctx: ZeroRouteContext; tx: any }) => {
        authorize(ctx.auth, "task.rename");
        validateTaskTitle(args.title);

        const existing = await tx.run(
          zql.task
            .where("id", args.id)
            .where("userId", ctx.auth.userId)
            .where("deleted", false)
            .one(),
          { type: "unknown" },
        );

        if (!existing) {
          throw new ValidationFailedError(`Task not found for rename: ${args.id}`);
        }

        await tx.mutate.task.update({
          id: args.id,
          title: args.title.trim(),
          updatedAt: Date.now(),
        });
      },
    ),
    complete: createMutator(
      mutatorArgsSchemas["task.complete"],
      async ({ args, ctx, tx }: { args: { id: string; done: boolean; clientId: string }; ctx: ZeroRouteContext; tx: any }) => {
        authorize(ctx.auth, "task.complete");

        const existing = await tx.run(
          zql.task
            .where("id", args.id)
            .where("userId", ctx.auth.userId)
            .where("deleted", false)
            .one(),
          { type: "unknown" },
        );

        if (!existing) {
          throw new ValidationFailedError(`Task not found for complete: ${args.id}`);
        }

        await tx.mutate.task.update({
          id: args.id,
          done: args.done,
          updatedAt: Date.now(),
        });
      },
    ),
  },
});
