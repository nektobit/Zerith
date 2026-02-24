import "dotenv/config";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";

import * as schema from "./schema";

const databaseUrl = process.env.DATABASE_URL ?? process.env.ZERO_UPSTREAM_DB ?? "postgres://postgres:postgres@localhost:5432/zerith";

export const sql = postgres(databaseUrl, {
  prepare: false,
  max: 10,
});

export const db = drizzle(sql, { schema });

export type DbClient = typeof db;

export async function closeDb(): Promise<void> {
  await sql.end({ timeout: 5 });
}

