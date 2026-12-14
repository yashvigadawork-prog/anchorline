import { describe, expect, it } from "vitest";
import { isMailEligible, parseMailIgnoreBefore } from "@/lib/email/eligibility";

const cutoff = new Date("2026-12-12T10:00:00Z");

describe("isMailEligible", () => {
  it("at the cutoff exactly is eligible", () => expect(isMailEligible(new Date("2026-12-12T10:00:00Z"), cutoff)).toBe(true));
  it("one second before is not", () => expect(isMailEligible(new Date("2026-12-12T09:59:59Z"), cutoff)).toBe(false));
  it("one second after is eligible", () => expect(isMailEligible(new Date("2026-12-12T10:00:01Z"), cutoff)).toBe(true));
  it("no cutoff makes everything ineligible", () => expect(isMailEligible(new Date("2030-01-01T00:00:00Z"), null)).toBe(false));
  it("an invalid cutoff or invalid date is ineligible", () => {
    expect(isMailEligible(new Date("2030-01-01T00:00:00Z"), new Date("nope"))).toBe(false);
    expect(isMailEligible(new Date("nope"), cutoff)).toBe(false);
  });
  it("compares instants, so timezone offsets do not matter", () => {
    expect(isMailEligible(new Date("2026-12-12T15:30:00+05:30"), cutoff)).toBe(true); // 10:00Z
    expect(isMailEligible(new Date("2026-12-12T15:29:59+05:30"), cutoff)).toBe(false);
    expect(isMailEligible(new Date("2026-12-12T04:59:59-05:00"), cutoff)).toBe(false); // 09:59:59Z
  });
});

describe("parseMailIgnoreBefore", () => {
  it("parses Z and offset times to the same instant", () => {
    expect(parseMailIgnoreBefore({ MAIL_IGNORE_BEFORE: "2026-12-12T10:00:00Z" })?.toISOString()).toBe("2026-12-12T10:00:00.000Z");
    expect(parseMailIgnoreBefore({ MAIL_IGNORE_BEFORE: "2026-12-12T15:30:00+05:30" })?.toISOString()).toBe("2026-12-12T10:00:00.000Z");
  });
  it.each([undefined, "", "   ", "yesterday", "2026-12-12", "2026-12-12T10:00:00", "2026-13-40T10:00:00Z"])(
    "gives null for %j, so no mail is eligible", (v) => {
      const d = parseMailIgnoreBefore({ MAIL_IGNORE_BEFORE: v });
      expect(d).toBeNull();
      expect(isMailEligible(new Date("2030-01-01T00:00:00Z"), d)).toBe(false);
    },
  );
});
