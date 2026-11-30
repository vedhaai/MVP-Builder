/**
 * All the words and links of the site in one place, so changing copy never means changing layout.
 * The design-tokens story replaces this placeholder content with the real copy from
 * openspec/page-map.md.
 */
export interface NavItem {
  to: string;
  label: string;
}

export interface Feature {
  title: string;
  body: string;
}

export const site = {
  name: "{{title}}",
  description: "Replace this line with one sentence that says what {{title}} is and who it is for.",
  nav: [
    { to: "/", label: "Home" },
    { to: "/about", label: "About" },
    { to: "/contact", label: "Contact" },
  ] satisfies NavItem[],
  features: [
    { title: "Fast", body: "Plain files served from anywhere. Nothing to wait for." },
    { title: "Simple", body: "No accounts, no database, nothing to keep running." },
    { title: "Yours", body: "Edit the text in one file and publish again." },
  ] satisfies Feature[],
  contact: { email: "hello@example.com" },
};

/** A mailto link that opens the visitor's own email app: a static site has no server to post a form to. */
export function mailtoLink(email: string, subject: string, body: string): string {
  const q = new URLSearchParams({ subject, body }).toString().replace(/\+/g, "%20");
  return `mailto:${email}?${q}`;
}

/** True when the nav item is the current page (the home link only matches "/" exactly). */
export function isActive(item: NavItem, pathname: string): boolean {
  return item.to === "/" ? pathname === "/" : pathname === item.to || pathname.startsWith(`${item.to}/`);
}
