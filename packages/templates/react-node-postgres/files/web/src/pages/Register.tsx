import { Link, useNavigate } from "react-router-dom";
import { useState, type FormEvent } from "react";
import { Alert } from "../components/Alert";
import { AuthLayout } from "../components/AuthLayout";
import { Button } from "../components/Button";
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
    <AuthLayout title="Create account" subtitle="It takes a minute. You can change everything later.">
      <form onSubmit={onSubmit} noValidate className="stack">
        <Field label="Email" id="email" name="email" type="email" autoComplete="email" icon="mail" placeholder="you@example.com" required />
        <Field
          label="Password"
          id="password"
          name="password"
          type="password"
          autoComplete="new-password"
          icon="lock"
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
    </AuthLayout>
  );
}
