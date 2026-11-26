import { Link, useNavigate } from "react-router-dom";
import { useState, type FormEvent } from "react";
import { AppShell } from "../components/AppShell";
import { Alert } from "../components/Alert";
import { Button } from "../components/Button";
import { Card } from "../components/Card";
import { Field } from "../components/Field";
import { api } from "../lib/api";
import { validateCredentials } from "../lib/validate";

export function Register() {
  const navigate = useNavigate();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const email = String(form.get("email") ?? "");
    const password = String(form.get("password") ?? "");
    const problems = validateCredentials(email, password);
    if (problems.email ?? problems.password) {
      setError(problems.email ?? problems.password);
      return;
    }
    setBusy(true);
    setError(undefined);
    const res = await api("/auth/register", { method: "POST", body: { email, password } });
    setBusy(false);
    if (res.ok) navigate("/dashboard");
    else setError(res.error);
  }

  return (
    <AppShell centered>
      <Card>
        <h1>Create account</h1>
        <form onSubmit={onSubmit} noValidate className="stack">
          <Field label="Email" id="email" name="email" type="email" autoComplete="email" required />
          <Field
            label="Password"
            id="password"
            name="password"
            type="password"
            autoComplete="new-password"
            required
            minLength={8}
            hint="At least 8 characters."
          />
          {error && <Alert tone="error">{error}</Alert>}
          <Button type="submit" busy={busy} block>
            Create account
          </Button>
        </form>
        <p className="muted text-sm">
          Already have an account? <Link to="/login">Sign in</Link>
        </p>
      </Card>
    </AppShell>
  );
}
