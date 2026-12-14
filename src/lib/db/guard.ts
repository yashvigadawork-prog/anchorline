// Migrations and seeding must never hit the production database by accident.
export const ALLOW_PRODUCTION_FLAG = "--allow-production";

/** Throws when APP_ENV is production and the explicit flag was not passed. Mentions no values. */
export function assertDbChangeAllowed(appEnv: string | undefined, argv: readonly string[]): void {
  if ((appEnv ?? "").trim() === "production" && !argv.includes(ALLOW_PRODUCTION_FLAG)) {
    throw new Error(`APP_ENV is production. Refusing to change the database without ${ALLOW_PRODUCTION_FLAG}.`);
  }
}
