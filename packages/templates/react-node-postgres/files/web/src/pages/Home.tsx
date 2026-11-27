import { Link } from "react-router-dom";
import { AppShell } from "../components/AppShell";

/**
 * Placeholder landing page in the template's default direction. The design-tokens story replaces it
 * with the layout concept in openspec/design-system.md: open with the most characteristic thing in
 * the product's world, with real copy, not a generic hero.
 */
export function Home() {
  return (
    <AppShell>
      <section className="landing" data-title="{{title}}">
        <div className="landing-copy stack stack-lg">
          <div className="stack">
            <h1 className="landing-title">{{title}}</h1>
            <p className="landing-lede">Sign in or create an account to continue.</p>
          </div>
          <div className="row">
            <Link to="/register" className="btn">
              Create account
            </Link>
            <Link to="/login" className="btn btn-secondary">
              Sign in
            </Link>
          </div>
        </div>
        <div className="landing-art" aria-hidden="true">
          <div className="landing-card">
            <span className="skeleton-line" />
            <span className="skeleton-line" />
            <span className="skeleton-line" />
          </div>
        </div>
      </section>
    </AppShell>
  );
}
