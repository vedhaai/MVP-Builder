import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// A static site: `pnpm build` writes plain files to dist/ that any static host can serve.
export default defineConfig({
  plugins: [react()],
  server: { port: 3000, strictPort: true },
  preview: { port: 3000, strictPort: true, host: true },
  // Unit tests live next to the code in src/. Playwright specs in e2e/ run with `pnpm e2e`.
  test: { include: ["src/**/*.test.ts"] },
});
