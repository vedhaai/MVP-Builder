/*
 * Screenshots for design review: every route in light and dark, at desktop and phone width.
 *
 *   pnpm build && pnpm start        # in one terminal (the app on http://localhost:3000)
 *   pnpm shots                      # in another; writes .mvpb-results/shots/*.png
 *   pnpm shots /pricing /settings   # more routes (the defaults are listed below)
 *
 * Pages behind sign-in are captured too: the script registers a throwaway account first
 * (SHOT_EMAIL / SHOT_PASSWORD override it). Open the PNGs (the coder and the reviewer can read
 * images) and judge hierarchy, spacing, contrast, and how it looks on a phone.
 */
import { mkdirSync } from "node:fs";
import { chromium } from "@playwright/test";

const base = process.env.BASE_URL ?? "http://localhost:3000";
const out = ".mvpb-results/shots";
const publicRoutes = ["/", "/login", "/register", "/styleguide"];
const signedInRoutes = ["/dashboard"];
const extra = process.argv.slice(2);
const email = process.env.SHOT_EMAIL ?? `shots-${Date.now()}@example.com`;
const password = process.env.SHOT_PASSWORD ?? "correct horse battery";

const sizes = [
  { name: "desktop", width: 1280, height: 800 },
  { name: "phone", width: 390, height: 844 },
];
const schemes = ["light", "dark"];
const slug = (route) => (route === "/" ? "home" : route.replace(/^\//, "").replace(/[^a-z0-9]+/gi, "-"));

mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
let taken = 0;
try {
  for (const scheme of schemes) {
    for (const size of sizes) {
      const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, colorScheme: scheme });
      const page = await context.newPage();
      const shoot = async (route) => {
        await page.goto(base + route, { waitUntil: "networkidle" });
        await page.screenshot({ path: `${out}/${slug(route)}-${size.name}-${scheme}.png`, fullPage: true });
        taken++;
      };
      for (const route of publicRoutes) await shoot(route);
      // sign in once per context so the signed-in pages render with data
      await page.goto(base + "/register", { waitUntil: "networkidle" });
      await page.getByLabel("Email").fill(email.replace("@", `+${scheme}${size.name}@`));
      await page.getByLabel("Password").fill(password);
      await page.getByRole("button", { name: /create account/i }).click();
      await page.waitForURL(/dashboard/, { timeout: 10_000 }).catch(() => undefined);
      for (const route of [...signedInRoutes, ...extra]) await shoot(route);
      await context.close();
    }
  }
  console.log(`Wrote ${taken} screenshots to ${out}/ (light and dark, desktop and phone).`);
} finally {
  await browser.close();
}
