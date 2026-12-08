import { defineConfig } from "vitest/config";

// The integration tests drive whole builds through the CLI; give them room.
export default defineConfig({
  test: {
    exclude: ["bundle/**", "node_modules/**", "dist/**"],
    testTimeout: 60_000, hookTimeout: 60_000,
    coverage: {
      provider: "v8",
      include: ["src/**"],
      exclude: ["src/index.ts"],
      reporter: ["text-summary", "lcov"],
      // A ratchet a few points under the measured level: raise it as coverage grows, never lower it to pass.
      thresholds: { statements: 86, branches: 72, functions: 88, lines: 90 },
    },
  },
});
