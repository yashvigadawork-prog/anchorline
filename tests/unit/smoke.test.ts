import { expect, it } from "vitest";
import { assertPaperBroker } from "@/lib/config/env";

it("vitest runs and the paper guard accepts the paper URL", () => {
  expect(() => assertPaperBroker("https://paper-api.alpaca.markets")).not.toThrow();
});
