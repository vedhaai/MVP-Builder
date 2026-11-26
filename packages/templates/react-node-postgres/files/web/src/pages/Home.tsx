import { Link } from "react-router-dom";
import { AppShell } from "../components/AppShell";

export function Home() {
  return (
    <AppShell centered>
      <div className="hero stack">
        <h1>{{title}}</h1>
        <p>Sign in or create an account to continue.</p>
        <div className="row row-center">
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
