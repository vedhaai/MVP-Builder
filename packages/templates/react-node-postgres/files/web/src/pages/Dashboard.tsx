import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { AppFrame, type NavGroup } from "../components/AppFrame";
import { Badge } from "../components/Badge";
import { DataTable } from "../components/DataTable";
import { EmptyState } from "../components/EmptyState";
import { SearchField } from "../components/SearchField";
import { StatCard } from "../components/StatCard";
import { api } from "../lib/api";

interface Me {
  id: string;
  email: string;
  role: string;
}

/** Stories add the product's own pages here, grouped the way the page map groups them. */
const NAV: NavGroup[] = [{ label: "Overview", items: [{ to: "/dashboard", label: "Dashboard", icon: "home" }] }];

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
      <main className="centered">
        <div className="stack" aria-busy="true">
          <span className="visually-hidden" role="status">
            Loading…
          </span>
          <span className="skeleton skeleton-title" />
          <span className="skeleton skeleton-block" />
        </div>
      </main>
    );
  }
  return (
    <AppFrame groups={NAV} user={me.email} onSignOut={signOut}>
      <div className="page-header">
        <div className="stack stack-sm">
          <h1>Dashboard</h1>
          <p className="muted">
            Signed in as <strong>{me.email}</strong> <Badge>{me.role}</Badge>
          </p>
        </div>
      </div>
      <div className="grid">
        <StatCard label="Total" value="0" icon="chart" hint="Appears once there is data" />
        <StatCard label="In progress" value="0" icon="records" hint="Appears once there is data" />
        <StatCard label="Completed" value="0" icon="home" hint="Appears once there is data" />
        <StatCard label="Team members" value="1" icon="user" hint="Just you for now" />
      </div>
      <DataTable
        label="Recent activity"
        columns={[
          { key: "name", header: "Name" },
          { key: "status", header: "Status" },
        ]}
        rows={[] as { id: string; name: string; status: string }[]}
        rowKey={(r) => r.id}
        toolbar={<SearchField label="Search recent activity" />}
        empty={<EmptyState title="Nothing here yet">Your product's features will appear on this page as they are built.</EmptyState>}
      />
    </AppFrame>
  );
}
