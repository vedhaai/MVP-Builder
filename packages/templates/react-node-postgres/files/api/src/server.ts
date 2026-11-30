import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createPool } from "./db.js";
import { runMigrations } from "./migrate.js";

const config = loadConfig();
const pool = createPool(config.databaseUrl);
// Apply any pending migrations before serving, so a new story's schema is never missing.
// Safe with several instances starting at once (the runner holds an advisory lock).
const applied = await runMigrations(pool);
if (applied.length) console.log(`Applied migrations: ${applied.join(", ")}`);

const app = buildApp(pool, { production: config.production });

const server = app.listen(config.port, "0.0.0.0", () => {
  console.log(`API listening on :${config.port}`);
});

const stop = () => {
  server.close(() => {
    void pool.end();
  });
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
