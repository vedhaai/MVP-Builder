import { Link, useNavigate } from "react-router-dom";
import { useState, type FormEvent } from "react";
import { Alert } from "../components/Alert";
import { AuthLayout } from "../components/AuthLayout";
import { Button } from "../components/Button";
import { Field } from "../components/Field";
import { api } from "../lib/api";

export function Login() {
  const navigate = useNavigate();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError(undefined);
    const res = await api("/auth/login", {
      method: "POST",
      body: { email: String(form.get("email") ?? ""), password: String(form.get("password") ?? "") },
    });
    setBusy(false);
    if (res.ok) navigate("/dashboard");
    else setError(res.error);
  }

  return (
    <AuthLayout title="Sign in" subtitle="Enter your email and password to pick up where you left off.">
      <form onSubmit={onSubmit} noValidate className="stack">
        <Field label="Email" id="email" name="email" type="email" autoComplete="email" icon="mail" placeholder="you@example.com" required />
        <Field label="Password" id="password" name="password" type="password" autoComplete="current-password" icon="lock" required />
        {error && <Alert tone="error">{error}</Alert>}
        <Button type="submit" busy={busy} block>
          Sign in
        </Button>
      </form>
      <p className="muted text-sm">
        New here? <Link to="/register">Create an account</Link>
      </p>
    </AuthLayout>
  );
}
