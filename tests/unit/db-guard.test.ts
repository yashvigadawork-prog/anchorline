// Written by backend, to be reviewed.
import { describe, expect, it } from "vitest";
import { ALLOW_PRODUCTION_FLAG, assertDbChangeAllowed } from "@/lib/db/guard";

describe("production guard", () => {
  it("refuses production without the flag", () => {
    expect(() => assertDbChangeAllowed("production", [])).toThrow(/Refusing/);
    expect(() => assertDbChangeAllowed(" production ", ["x"])).toThrow(/Refusing/);
  });
  it("allows production with the flag, and other environments without it", () => {
    expect(() => assertDbChangeAllowed("production", [ALLOW_PRODUCTION_FLAG])).not.toThrow();
    for (const e of ["local", "test", undefined, ""]) expect(() => assertDbChangeAllowed(e, [])).not.toThrow();
  });
});
