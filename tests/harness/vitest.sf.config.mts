// QA harness self-test config (spec 15.4). Runs ONLY the tests that are written to fail (tests/harness/sf).
// requireAssertions makes a test with no expect() fail, which the project's main config does not (see QA_REPORT).
import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  root: fileURLToPath(new URL("../..", import.meta.url)),
  resolve: { alias: { "@": fileURLToPath(new URL("../../src", import.meta.url)) } },
  test: {
    include: ["tests/harness/sf/**/*.sf.ts"],
    environment: "node",
    testTimeout: 1000,
    expect: { requireAssertions: true },
  },
});
