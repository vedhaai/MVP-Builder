import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { AppShell } from "../components/AppShell";
import { Badge } from "../components/Badge";
import { Button } from "../components/Button";
import { Card } from "../components/Card";
import { EmptyState } from "../components/EmptyState";
import { api } from "../lib/api";

interface Me {
  id: string;
  email: string;
  role: string;
}

export function Dashboard() {
  const navigate = useNavigate();
  const [me, setMe] = useState<Me>();

  useEffect(() => {
    api<Me>("/me").then((res) => {
      if (res.ok && res.data) setMe(res.data);
      else navigate("/login", { replace: true });
    });
  }, [navigate]);

  async function signOut() {
    await api("/auth/logout", { method: "POST" });
    navigate("/login");
  }

  if (!me) {
    return (
      <AppShell>
        <div className="stack" aria-busy="true">
          <span className="visually-hidden" role="status">
            Loading…
          </span>
          <span className="skeleton skeleton-title" />
          <span className="skeleton skeleton-block" />
        </div>
      </AppShell>
    );
  }
  return (
    <AppShell
      nav={
        <Button variant="secondary" small type="button" onClick={signOut}>
          Sign out
        </Button>
      }
    >
      <div className="page-header">
        <div className="stack stack-sm">
          <h1>Dashboard</h1>
          <p className="muted">
            Signed in as <strong>{me.email}</strong> <Badge>{me.role}</Badge>
          </p>
        </div>
      </div>
      <Card title="Get started">
        <EmptyState title="Nothing here yet">Your product's features will appear on this page as they are built.</EmptyState>
      </Card>
    </AppShell>
  );
}
