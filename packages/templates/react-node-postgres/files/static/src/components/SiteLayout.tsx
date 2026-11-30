import type { ReactNode } from "react";
import { Link, NavLink } from "react-router-dom";
import { site } from "../content/site";
import { ThemeToggle } from "./ThemeToggle";

/** Header, main landmark and footer shared by every page of the site. */
export function SiteLayout({ children }: { children: ReactNode }) {
  return (
    <div className="home" data-title={site.name}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="float-nav">
        <Link to="/" className="brand">
          <span className="brand-mark" aria-hidden="true">
            {site.name.charAt(0).toUpperCase()}
          </span>
          {site.name}
        </Link>
        <nav className="float-nav-links" aria-label="Main">
          {site.nav.map((item) => (
            <NavLink key={item.to} to={item.to} end={item.to === "/"} className="btn btn-ghost btn-sm">
              {item.label}
            </NavLink>
          ))}
          <ThemeToggle />
        </nav>
      </header>
      <main id="main" className="container stack stack-lg site-main">
        {children}
      </main>
      <footer className="container site-footer">
        <p>
          © {new Date().getFullYear()} {site.name}
        </p>
      </footer>
    </div>
  );
}
