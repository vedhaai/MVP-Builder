import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { ThemeToggle } from "./ThemeToggle";

interface Props {
  /** Navigation and actions shown on the right of the header. */
  nav?: ReactNode;
  children: ReactNode;
  /** Centers the content in a narrow column (sign-in, register, landing). */
  centered?: boolean;
}

const TITLE = document.title;

/** The frame every page sits in: skip link, header with brand and theme toggle, main landmark. */
export function AppShell({ nav, children, centered }: Props) {
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="app-header">
        <div className="container">
          <Link to="/" className="brand">
            <span className="brand-mark" aria-hidden="true">
              {TITLE.charAt(0).toUpperCase()}
            </span>
            {TITLE}
          </Link>
          <nav className="app-nav" aria-label="Main">
            {nav}
            <ThemeToggle />
          </nav>
        </div>
      </header>
      <main id="main" className={centered ? "centered" : "app-main"}>
        {centered ? children : <div className="container">{children}</div>}
      </main>
    </>
  );
}
