import { and, desc, eq, inArray, lte } from "drizzle-orm";
import { ConflictError, NotFoundError, ValidationFailedError } from "@zerith/sync-kit";

import type { DbClient } from "../db/client";
import { requestDedup, task } from "../db/schema";

export interface TaskEntity {
  id: string;
  userId: string;
  title: string;
  done: boolean;
  deleted: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ListTaskInput {
  userId: string;
  status: "open" | "done" | "all";
  limit: number;
}

function toTaskEntity(row: typeof task.$inferSelect): TaskEntity {
  return {
    id: row.id,
    userId: row.userId,
    title: row.title,
    done: row.done,
    deleted: row.deleted,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function validateTaskTitle(title: string): void {
  const trimmed = title.trim();
  if (trimmed.length === 0) {
    throw new ValidationFailedError("Task title cannot be empty");
  }

  if (trimmed.length > 200) {
    throw new ValidationFailedError("Task title is too long");
  }
}

export async function listTasks(db: DbClient, input: ListTaskInput): Promise<TaskEntity[]> {
  const whereParts = [eq(task.userId, input.userId), eq(task.deleted, false)];

  if (input.status === "open") {
    whereParts.push(eq(task.done, false));
  }

  if (input.status === "done") {
    whereParts.push(eq(task.done, true));
  }

  const rows = await db
    .select()
    .from(task)
    .where(and(...whereParts))
    .orderBy(desc(task.updatedAt))
    .limit(input.limit);

  return rows.map(toTaskEntity);
}

export async function getTaskById(db: DbClient, userId: string, id: string): Promise<TaskEntity | null> {
  const [row] = await db
    .select()
    .from(task)
    .where(and(eq(task.id, id), eq(task.userId, userId), eq(task.deleted, false)))
    .limit(1);

  return row ? toTaskEntity(row) : null;
}

export async function createTask(
  db: DbClient,
  params: {
    userId: string;
    title: string;
    id?: string;
  },
): Promise<TaskEntity> {
  validateTaskTitle(params.title);

  const now = new Date();
  const id = params.id ?? crypto.randomUUID();

  const [inserted] = await db
    .insert(task)
    .values({
      id,
      userId: params.userId,
      title: params.title.trim(),
      done: false,
      deleted: false,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  if (!inserted) {
    throw new ConflictError("Task insert failed");
  }

  return toTaskEntity(inserted);
}

async function requireOwnedTask(db: DbClient, userId: string, id: string): Promise<typeof task.$inferSelect> {
  const [row] = await db
    .select()
    .from(task)
    .where(and(eq(task.id, id), eq(task.userId, userId)))
    .limit(1);

  if (!row) {
    throw new NotFoundError(`Task not found: ${id}`);
  }

  if (row.deleted) {
    throw new ConflictError(`Task is deleted: ${id}`);
  }

  return row;
}

export async function renameTask(
  db: DbClient,
  params: {
    userId: string;
    id: string;
    title: string;
  },
): Promise<TaskEntity> {
  validateTaskTitle(params.title);
  await requireOwnedTask(db, params.userId, params.id);

  const [updated] = await db
    .update(task)
    .set({
      title: params.title.trim(),
      updatedAt: new Date(),
    })
    .where(and(eq(task.id, params.id), eq(task.userId, params.userId), eq(task.deleted, false)))
    .returning();

  if (!updated) {
    throw new NotFoundError(`Task not found: ${params.id}`);
  }

  return toTaskEntity(updated);
}

export async function completeTask(
  db: DbClient,
  params: {
    userId: string;
    id: string;
    done: boolean;
  },
): Promise<TaskEntity> {
  await requireOwnedTask(db, params.userId, params.id);

  const [updated] = await db
    .update(task)
    .set({
      done: params.done,
      updatedAt: new Date(),
    })
    .where(and(eq(task.id, params.id), eq(task.userId, params.userId), eq(task.deleted, false)))
    .returning();

  if (!updated) {
    throw new NotFoundError(`Task not found: ${params.id}`);
  }

  return toTaskEntity(updated);
}

export async function softDeleteTask(
  db: DbClient,
  params: {
    userId: string;
    id: string;
  },
): Promise<void> {
  await requireOwnedTask(db, params.userId, params.id);

  await db
    .update(task)
    .set({
      deleted: true,
      updatedAt: new Date(),
    })
    .where(and(eq(task.id, params.id), eq(task.userId, params.userId)));
}

export async function pruneExpiredDedupEntries(db: DbClient): Promise<number> {
  const result = await db
    .delete(requestDedup)
    .where(lte(requestDedup.expiresAt, new Date()))
    .returning({
      clientId: requestDedup.clientId,
    });

  return result.length;
}

export async function getTasksByIds(db: DbClient, userId: string, ids: string[]): Promise<TaskEntity[]> {
  if (ids.length === 0) {
    return [];
  }

  const rows = await db
    .select()
    .from(task)
    .where(and(eq(task.userId, userId), inArray(task.id, ids), eq(task.deleted, false)));

  return rows.map(toTaskEntity);
}
