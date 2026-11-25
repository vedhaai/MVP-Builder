import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// The browser only talks to this origin; /api/* is proxied to the API so cookies stay first-party.
const api = process.env["API_URL"] ?? "http://localhost:4000";
const proxy = { "/api": { target: api, changeOrigin: true, rewrite: (p: string) => p.replace(/^\/api/, "") } };

export default defineConfig({
  plugins: [react()],
  server: { port: 3000, strictPort: true, proxy },
  preview: { port: 3000, strictPort: true, host: true, proxy },
  // Unit tests live next to the code in src/. Playwright specs in e2e/ run with `pnpm e2e`.
  test: { include: ["src/**/*.test.ts"] },
});
