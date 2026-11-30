import { describe, expect, test } from "vitest";
import { isActive, mailtoLink, site } from "./site";

describe("site content", () => {
  test("every nav item has a label and a path that starts with a slash", () => {
    for (const item of site.nav) {
      expect(item.label.length).toBeGreaterThan(0);
      expect(item.to.startsWith("/")).toBe(true);
    }
  });

  test("the home link is active only on the home page", () => {
    const [home, about] = site.nav;
    expect(isActive(home!, "/")).toBe(true);
    expect(isActive(home!, "/about")).toBe(false);
    expect(isActive(about!, "/about")).toBe(true);
    expect(isActive(about!, "/about/team")).toBe(true);
    expect(isActive(about!, "/aboutus")).toBe(false);
  });

  test("the contact link encodes the subject and message", () => {
    const link = mailtoLink("a@b.co", "Hi there", "Line one & two");
    expect(link.startsWith("mailto:a@b.co?")).toBe(true);
    expect(link).toContain("subject=Hi%20there");
    expect(link).toContain("body=Line%20one%20%26%20two");
  });
});
