import type { Page } from "@playwright/test";

/** Monorepo: the tests run against the real API, so nothing is mocked. */
export async function installApi(page: Page): Promise<void> {
  void page;
}
