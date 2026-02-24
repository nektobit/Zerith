export interface IdempotencyRecord<T> {
  userId: string;
  actionKey: string;
  clientId: string;
  response: T;
  createdAt: Date;
  expiresAt: Date;
}

export interface IdempotencyRepository<T> {
  find(userId: string, actionKey: string, clientId: string): Promise<IdempotencyRecord<T> | null>;
  save(record: IdempotencyRecord<T>): Promise<void>;
}

export interface ExecuteIdempotentInput<T> {
  repository: IdempotencyRepository<T>;
  userId: string;
  actionKey: string;
  clientId: string;
  ttlMs?: number;
  run: () => Promise<T>;
}

export interface ExecuteIdempotentResult<T> {
  value: T;
  deduped: boolean;
}

// Shared algorithm used by server and MCP write tools.
export async function executeIdempotent<T>(
  input: ExecuteIdempotentInput<T>,
): Promise<ExecuteIdempotentResult<T>> {
  const { repository, userId, actionKey, clientId, run } = input;
  const ttlMs = input.ttlMs ?? 1000 * 60 * 60 * 24;

  const existing = await repository.find(userId, actionKey, clientId);
  if (existing) {
    return {
      value: existing.response,
      deduped: true,
    };
  }

  const value = await run();
  const createdAt = new Date();
  const expiresAt = new Date(createdAt.getTime() + ttlMs);

  await repository.save({
    userId,
    actionKey,
    clientId,
    response: value,
    createdAt,
    expiresAt,
  });

  return {
    value,
    deduped: false,
  };
}
