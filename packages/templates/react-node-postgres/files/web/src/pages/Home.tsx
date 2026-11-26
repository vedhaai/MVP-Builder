import { Link } from "react-router-dom";
import { AppShell } from "../components/AppShell";

/**
 * Placeholder landing page. The design-tokens story replaces this with the layout concept in
 * openspec/design-system.md: open with the most characteristic thing in the product's world,
 * with real copy, not a generic hero.
 */
export function Home() {
  return (
    <AppShell>
      <div className="landing stack stack-lg">
        <div className="stack">
          <h1 className="landing-title">{{title}}</h1>
          <p className="landing-lede muted">Sign in or create an account to continue.</p>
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
    </AppShell>
  );
}
