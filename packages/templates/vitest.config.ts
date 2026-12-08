import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**"],
      reporter: ["text-summary", "lcov"],
      // A ratchet a few points under the measured level: raise it as coverage grows, never lower it to pass.
      thresholds: { statements: 95, branches: 62, functions: 95, lines: 97 },
    },
  },
});
