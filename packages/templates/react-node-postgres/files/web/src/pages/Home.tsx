import { Link } from "react-router-dom";

export function Home() {
  return (
    <main>
      <h1>{{title}}</h1>
      <p className="muted">Sign in or create an account to continue.</p>
      <p>
        <Link to="/login">Sign in</Link> · <Link to="/register">Create account</Link>
      </p>
    </main>
  );
}
