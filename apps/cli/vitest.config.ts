import { defineConfig } from "vitest/config";

// The integration tests drive whole builds through the CLI; give them room.
export default defineConfig({
  test: { exclude: ["bundle/**", "node_modules/**", "dist/**"], testTimeout: 60_000, hookTimeout: 60_000 },
});
