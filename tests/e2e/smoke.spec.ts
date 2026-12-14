// Playwright smoke: the public links open without login and show no secrets. Needs the dev server (E2E_URL) and demo data.
import { expect, test } from "@playwright/test";

const BASE = process.env.E2E_URL ?? "http://localhost:3177";
test.use({ baseURL: BASE, channel: "chrome" });

for (const [path, heading] of [["/", /news-driven/], ["/karthik", /Karthik view/], ["/overview", /Overview for Mr Anand/], ["/family/1", /Family 1/], ["/family/14", /Family 14/]] as const) {
  test(`${path} opens`, async ({ page }) => {
    const errors: string[] = [];
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    const res = await page.goto(path);
    expect(res?.status()).toBe(200);
    await expect(page.locator("h1").first()).toHaveText(heading);
    await expect(page.getByText("Paper trading: simulated money")).toBeVisible();
    await expect(page.getByText("Loading latest numbers...")).toHaveCount(0, { timeout: 15000 });
    expect(await page.content()).not.toMatch(/postgres(ql)?:\/\/|api[_-]?key|@gmail\.com/i);
    expect(errors).toEqual([]);
  });
}
test("/family/15 is 404", async ({ page }) => {
  const res = await page.goto("/family/15");
  expect(res?.status()).toBe(404);
  await expect(page.getByText("This family page does not exist.")).toBeVisible();
});
test("landing links lead to the views", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: /Karthik: full detail/ }).click();
  await expect(page).toHaveURL(/\/karthik$/);
  await page.goto("/");
  await page.getByRole("link", { name: "Family 3" }).click();
  await expect(page).toHaveURL(/\/family\/3$/);
});
test("a trade row expands", async ({ page }) => {
  await page.goto("/karthik");
  const row = page.getByRole("button", { name: /DEMO-01 Acme/ });
  await expect(row).toBeVisible({ timeout: 15000 });
  // the click can land before the page finishes loading its scripts, so retry until it takes effect
  await expect(async () => { await row.click(); await expect(row).toHaveAttribute("aria-expanded", "true", { timeout: 1000 }); }).toPass({ timeout: 10000 });
  await expect(page.getByText("Why it was bought")).toBeVisible();
});
