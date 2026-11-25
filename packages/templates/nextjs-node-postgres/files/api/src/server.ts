import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createPool } from "./db.js";

const config = loadConfig();
const pool = createPool(config.databaseUrl);
const app = buildApp(pool, { production: config.production });

await app.listen({ port: config.port, host: "0.0.0.0" });
console.log(`API listening on :${config.port}`);

const stop = async () => {
  await app.close();
  await pool.end();
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
