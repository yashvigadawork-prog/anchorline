// QA harness self-test (spec 15.4). Runs the tests that are written to fail and checks that the harness reports each as a
// failure. If any of them passes, the harness cannot be trusted. T-SF-07 must show as skipped and never as passed.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

type R = { fullName: string; status: string; failureMessages?: string[] };
function runSf(): R[] {
  const dir = mkdtempSync(join(tmpdir(), "anch-sf-"));
  const out = join(dir, "r.json");
  try {
    spawnSync(process.execPath, ["node_modules/vitest/vitest.mjs", "run", "--config", "tests/harness/vitest.sf.config.mts", "--reporter=json", `--outputFile=${out}`], {
      cwd: process.cwd(), encoding: "utf8", env: { PATH: process.env.PATH ?? "" } as unknown as NodeJS.ProcessEnv, timeout: 120_000,
    });
    const j = JSON.parse(readFileSync(out, "utf8"));
    return j.testResults.flatMap((f: { assertionResults: R[] }) => f.assertionResults);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const results = runSf();
const find = (id: string) => results.find((r) => r.fullName.includes(`[${id}]`));

describe("[T-SF] the harness reports the tests that should fail as failures", () => {
  it("the run found all nine tests (so a missing file cannot look like success)", () => expect(results).toHaveLength(9));
  it("[T-SF-00] control: the true assertion passes (the harness does not fail everything)", () => expect(find("T-SF-00")?.status).toBe("passed"));
  for (const id of ["T-SF-01", "T-SF-02", "T-SF-03", "T-SF-04", "T-SF-05", "T-SF-06", "T-SF-08"]) {
    it(`[${id}] is reported as failed`, () => expect(find(id)?.status).toBe("failed"));
  }
  it("[T-SF-05] fails because of 'no assertions', not for some other reason", () => {
    expect((find("T-SF-05")?.failureMessages ?? []).join(" ")).toMatch(/assertion/i);
  });
  it("[T-SF-08] fails by timeout, it does not hang or pass", () => {
    expect((find("T-SF-08")?.failureMessages ?? []).join(" ")).toMatch(/timed out/i);
  });
  it("[T-SF-07] a skipped case is reported as skipped, never as passed", () => {
    expect(find("T-SF-07")?.status).toBe("skipped");
    expect(find("T-SF-07")?.status).not.toBe("passed");
  });
});
