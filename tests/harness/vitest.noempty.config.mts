// QA harness check (spec 15.4): the main suite with requireAssertions on. Any test with no expect() fails here.
// Run: npx vitest run --config tests/harness/vitest.noempty.config.mts   (the main config does not set this switch)
import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  root: fileURLToPath(new URL("../..", import.meta.url)),
  resolve: { alias: { "@": fileURLToPath(new URL("../../src", import.meta.url)) } },
  test: { include: ["tests/**/*.test.ts"], environment: "node", expect: { requireAssertions: true } },
});
