import { defineConfig } from "@playwright/test";

// A static site has no API: the built site is served by `vite preview` and tested as a visitor sees it.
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
