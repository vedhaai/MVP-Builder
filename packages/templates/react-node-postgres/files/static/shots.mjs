/*
 * Screenshots for design review: every route in light and dark, at desktop and phone width.
 *
 *   pnpm build && pnpm start        # in one terminal (the site on http://localhost:3000)
 *   pnpm shots                      # in another; writes .mvpb-results/shots/*.png
 *   pnpm shots /pricing /faq        # more routes (the defaults are listed below)
 *
 * Open the PNGs (the coder and the reviewer can read images) and judge hierarchy, spacing,
 * contrast, and how it looks on a phone.
 */
import { mkdirSync } from "node:fs";
import { chromium } from "@playwright/test";

const base = process.env.BASE_URL ?? "http://localhost:3000";
const out = ".mvpb-results/shots";
const routes = ["/", "/about", "/contact", "/styleguide", ...process.argv.slice(2)];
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
      for (const route of routes) {
        await page.goto(base + route, { waitUntil: "networkidle" });
        await page.screenshot({ path: `${out}/${slug(route)}-${size.name}-${scheme}.png`, fullPage: true });
        taken++;
      }
      await context.close();
    }
  }
  console.log(`Wrote ${taken} screenshots to ${out}/ (light and dark, desktop and phone).`);
} finally {
  await browser.close();
}
