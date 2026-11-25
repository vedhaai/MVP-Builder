import { createPool } from "../src/db.js";
import { runMigrations } from "../src/migrate.js";

export const TEST_DATABASE_URL =
  process.env["DATABASE_URL"] ?? "postgres://postgres:postgres@localhost:5432/app_test";

/** Runs the real migrations once against the test database before any test file. */
export default async function setup(): Promise<void> {
  const pool = createPool(TEST_DATABASE_URL);
  try {
    await runMigrations(pool);
  } finally {
    await pool.end();
  }
}
