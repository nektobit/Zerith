import { defineMutator, defineMutators } from "@rocicorp/zero";
import { mutatorArgsSchemas } from "@zerith/sync-kit";

function nowMs(): number {
  return Date.now();
}

export const namedMutators = defineMutators({
  task: {
    create: defineMutator(mutatorArgsSchemas["task.create"], async ({ tx, args }) => {
      await tx.mutate.task.insert({
        id: crypto.randomUUID(),
        userId: "client-temporary",
        title: args.title.trim(),
        done: false,
        deleted: false,
        createdAt: nowMs(),
        updatedAt: nowMs(),
      });
    }),
    rename: defineMutator(mutatorArgsSchemas["task.rename"], async ({ tx, args }) => {
      await tx.mutate.task.update({
        id: args.id,
        title: args.title.trim(),
        updatedAt: nowMs(),
      });
    }),
    complete: defineMutator(mutatorArgsSchemas["task.complete"], async ({ tx, args }) => {
      await tx.mutate.task.update({
        id: args.id,
        done: args.done,
        updatedAt: nowMs(),
      });
    }),
  },
});
