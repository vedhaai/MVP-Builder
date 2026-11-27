import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { ThemeToggle } from "./ThemeToggle";

const TITLE = document.title;

interface Props {
  /** The page's one h1, for example "Welcome back". */
  title: string;
  /** One line under the title. */
  subtitle?: string;
  /** Headline and sentence on the brand panel. */
  panelTitle?: string;
  panelText?: string;
  children: ReactNode;
}

/**
 * Sign-in and register: the form on one half, a brand panel on the other (hidden on small screens).
 * The design-tokens story gives the panel the product's own message and imagery.
 */
export function AuthLayout({ title, subtitle, panelTitle, panelText, children }: Props) {
  return (
    <div className="auth">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <div className="auth-form-side">
        <header className="auth-top">
          <Link to="/" className="brand">
            <span className="brand-mark" aria-hidden="true">
              {TITLE.charAt(0).toUpperCase()}
            </span>
            {TITLE}
          </Link>
          <ThemeToggle />
        </header>
        <main id="main" className="auth-main">
          <div className="auth-card stack stack-lg">
            <div className="stack stack-sm">
              <h1>{title}</h1>
              {subtitle && <p className="muted">{subtitle}</p>}
            </div>
            {children}
          </div>
        </main>
      </div>
      <aside className="auth-panel" aria-hidden="true">
        <div className="auth-panel-copy">
          <p className="auth-panel-title">{panelTitle ?? `Welcome to ${TITLE}`}</p>
          <p className="auth-panel-text">{panelText ?? "Everything you need, in one place, ready when you are."}</p>
        </div>
        <div className="auth-preview">
          <div className="auth-preview-card">
            <span className="auth-preview-line" />
            <span className="auth-preview-bars">
              <span style={{ height: "35%" }} />
              <span style={{ height: "60%" }} />
              <span style={{ height: "45%" }} />
              <span style={{ height: "85%" }} />
              <span style={{ height: "70%" }} />
            </span>
          </div>
        </div>
      </aside>
    </div>
  );
}
