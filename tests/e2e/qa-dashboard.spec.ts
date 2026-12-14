// QA (independent) dashboard checks: a11y basics, no emails or secrets, mobile width, stale data shown, no-JS content. Demo data seeded with --stale.
import { expect, test } from "@playwright/test";

const BASE = process.env.E2E_URL ?? "http://localhost:3177";
test.use({ baseURL: BASE, channel: "chrome" });
const PAGES = ["/", "/karthik", "/overview", "/family/1", "/family/14"];

for (const path of PAGES) {
  test(`${path}: a11y basics, no secrets or addresses, no sideways scroll on a phone`, async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    const res = await page.goto(path);
    expect(res?.status()).toBe(200);
    await expect(page.getByText("Loading latest numbers...")).toHaveCount(0, { timeout: 20000 });
    const html = await page.content();
    expect(html).not.toMatch(/[\w.+-]+@[\w-]+\.[a-z]{2,}/i);
    expect(html).not.toMatch(/postgres(ql)?:\/\/|api[_-]?key|secret|password|ALPACA_|GEMINI_|bearer /i);
    expect(await page.locator("html").getAttribute("lang")).toBeTruthy();
    expect(await page.title()).not.toBe("");
    expect(await page.locator("h1").count()).toBe(1);
    expect(await page.locator("main, [role=main]").count()).toBeGreaterThan(0);
    expect(await page.locator("img:not([alt])").count()).toBe(0);
    const unnamed = await page.locator("button, a").evaluateAll((els) => els.filter((e) => !(e.textContent || "").trim() && !e.getAttribute("aria-label") && !e.getAttribute("title")).length);
    expect(unnamed).toBe(0);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });
}
test("stale data is shown as stale, not as fresh numbers", async ({ page }) => {
  await page.goto("/karthik");
  await expect(page.getByText("Loading latest numbers...")).toHaveCount(0, { timeout: 20000 });
  await expect(page.getByText(/stale|old data|not updated|out of date|hours old/i).first()).toBeVisible();
  await page.screenshot({ path: "/private/tmp/claude-501/s/103165040276/scratchpad/stale-karthik.png", fullPage: true });
});
test("the page keeps its text with JavaScript off (the link still shows something)", async ({ browser }) => {
  const ctx = await browser.newContext({ javaScriptEnabled: false });
  const p = await ctx.newPage();
  await p.goto(`${BASE}/overview`);
  await expect(p.locator("h1").first()).toBeVisible();
  await ctx.close();
});
test("family pages 0, 15, abc, -1, 1.5 are 404, not errors", async ({ page }) => {
  for (const n of ["0", "15", "abc", "-1", "1.5", "01"]) expect((await page.goto(`/family/${n}`))?.status(), n).toBe(404);
});
