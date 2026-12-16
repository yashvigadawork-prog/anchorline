import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    // Each in-memory database takes a while to start; with every file in parallel that can pass the 10 s default.
    hookTimeout: 60_000,
    testTimeout: 30_000,
  },
});
