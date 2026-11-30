import { defineConfig } from "@playwright/test";

const databaseUrl = process.env["DATABASE_URL"] ?? "postgres://postgres:postgres@127.0.0.1:5432/app_test";

// Full stack: the real Django API and the real (built) web app against a real database.
export default defineConfig({
  testDir: "e2e",
  fullyParallel: false,
  retries: process.env["CI"] ? 1 : 0,
  reporter: [["list"], ["json", { outputFile: ".mvpb-results/e2e.json" }]],
  use: { baseURL: "http://localhost:3000" },
  webServer: [
    {
      command: "python manage.py migrate --noinput && python manage.py runserver 127.0.0.1:4000 --noreload",
      cwd: "../api",
      url: "http://localhost:4000/health",
      reuseExistingServer: !process.env["CI"],
      env: { DATABASE_URL: databaseUrl, PORT: "4000" },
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
