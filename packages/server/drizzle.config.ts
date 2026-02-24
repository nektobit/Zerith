import "dotenv/config";
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./packages/server/src/db/schema.ts",
  out: "./packages/server/drizzle",
  dbCredentials: {
    url: process.env.DATABASE_URL ?? process.env.ZERO_UPSTREAM_DB ?? "postgres://postgres:postgres@localhost:5432/zerith",
  },
});

