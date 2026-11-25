import { defineConfig } from "@playwright/test";

// Separate-repos layout: this repo only has the web app, so the API is mocked in e2e/support.ts
// following the contract in the spec repo. Full-stack e2e runs in final testing, with both repos.
export default defineConfig({
  testDir: "e2e",
  fullyParallel: false,
  retries: process.env["CI"] ? 1 : 0,
  reporter: [["list"], ["json", { outputFile: ".mvpb-results/e2e.json" }]],
  use: { baseURL: "http://localhost:3000" },
  webServer: {
    command: "pnpm start",
    url: "http://localhost:3000",
    reuseExistingServer: !process.env["CI"],
    timeout: 120_000,
  },
});
