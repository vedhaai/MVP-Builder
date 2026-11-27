import { Link } from "react-router-dom";
import { ThemeToggle } from "../components/ThemeToggle";

/**
 * Placeholder landing page in the template's default direction: a floating navbar, a big headline,
 * two buttons and a stack of product cards. The design-tokens story replaces it with the layout
 * concept in openspec/design-system.md: open with the most characteristic thing in the product's
 * world, with real copy, not a generic hero.
 */
export function Home() {
  return (
    <div className="home" data-title="{{title}}">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="float-nav">
        <Link to="/" className="brand">
          <span className="brand-mark" aria-hidden="true">
            {"{{title}}".charAt(0).toUpperCase()}
          </span>
          {{title}}
        </Link>
        <nav className="float-nav-links" aria-label="Main">
          <Link to="/login" className="btn btn-ghost btn-sm">
            Sign in
          </Link>
          <Link to="/register" className="btn btn-sm">
            Get started
          </Link>
          <ThemeToggle />
        </nav>
      </header>
      <main id="main" className="home-hero">
        <div className="home-copy stack stack-lg">
          <div className="stack">
            <h1 className="home-title">{{title}}</h1>
            <p className="home-lede">Sign in or create an account to continue.</p>
          </div>
          <div className="row home-actions">
            <Link to="/register" className="btn">
              Create account
            </Link>
            <Link to="/login" className="btn btn-secondary">
              Sign in
            </Link>
          </div>
        </div>
        <div className="home-art" aria-hidden="true">
          <div className="home-card home-card-a">
            <span className="skeleton-line" />
            <span className="skeleton-line" />
          </div>
          <div className="home-card home-card-b">
            <span className="skeleton-line" />
            <span className="skeleton-line" />
          </div>
          <div className="home-card home-card-c">
            <span className="skeleton-line" />
            <span className="skeleton-line" />
          </div>
        </div>
      </main>
    </div>
  );
}
