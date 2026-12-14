// Prints SET or MISSING for every variable. Never prints a value (spec Part 5.3).
import { config } from "dotenv";
import {
  assertPaperBroker,
  BRAKE_VARS,
  isSet,
  loadEnv,
  OPTIONAL_VARS,
  REQUIRED_FOR_TRADING,
  requireBrakes,
} from "../src/lib/config/env";

config({ path: ".env.local", quiet: true });

let missingRequired = 0;
const show = (title: string, names: readonly string[], required: boolean) => {
  console.log(`\n${title}`);
  for (const n of names) {
    const ok = isSet(process.env, n);
    if (!ok && required) missingRequired++;
    console.log(`  ${n.padEnd(28)} ${ok ? "SET" : "MISSING"}`);
  }
};

show("Required for trading", REQUIRED_FOR_TRADING, true);
show("Required brakes (blank = AI calls and orders refuse to run)", BRAKE_VARS, true);
show("Optional (blank is fine)", OPTIONAL_VARS, false);

console.log("\nGuards");
try {
  assertPaperBroker(process.env.ALPACA_BASE_URL);
  console.log("  paper-URL guard              PASS");
} catch {
  console.log("  paper-URL guard              FAIL (ALPACA_BASE_URL is not the paper address)");
  missingRequired++;
}
try {
  requireBrakes(); // SET is not enough: a brake must also be a valid positive number
  console.log("  brake values                 PASS");
} catch (e) {
  console.log(`  brake values                 FAIL (${(e as Error).message})`);
  missingRequired++;
}
try {
  const env = loadEnv();
  console.log(`  APP_ENV                      ${env.APP_ENV}`);
  console.log(`  TRADING_ENABLED / DRY_RUN    ${env.TRADING_ENABLED} / ${env.DRY_RUN}`);
} catch (e) {
  console.log(`  env format                   INVALID: ${(e as Error).message}`);
  missingRequired++;
}

console.log(`\n${missingRequired === 0 ? "OK" : `${missingRequired} required item(s) missing or invalid`}`);
process.exit(missingRequired === 0 ? 0 : 1);
