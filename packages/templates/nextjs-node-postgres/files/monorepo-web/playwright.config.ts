import { defineConfig } from "@playwright/test";

const databaseUrl = process.env["DATABASE_URL"] ?? "postgres://postgres:postgres@localhost:5432/app_test";

// Full stack: the real API (built) and the real web app (built) against a real database.
export default defineConfig({
  testDir: "e2e",
  fullyParallel: false,
  retries: process.env["CI"] ? 1 : 0,
  reporter: [["list"], ["json", { outputFile: ".mvpb-results/e2e.json" }]],
  use: { baseURL: "http://localhost:3000" },
  webServer: [
    {
      command: "pnpm --dir ../api start",
      url: "http://localhost:4000/health",
      reuseExistingServer: !process.env["CI"],
      env: { DATABASE_URL: databaseUrl, NODE_ENV: "test", PORT: "4000" },
      timeout: 60_000,
    },
    {
      command: "pnpm start",
      url: "http://localhost:3000",
      reuseExistingServer: !process.env["CI"],
      timeout: 120_000,
    },
  ],
});
