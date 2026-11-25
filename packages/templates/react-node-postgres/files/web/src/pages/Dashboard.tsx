import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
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
      <main>
        <p className="muted">Loading…</p>
      </main>
    );
  }
  return (
    <main>
      <h1>Dashboard</h1>
      <p>
        Signed in as <strong>{me.email}</strong>
      </p>
      <button type="button" onClick={signOut}>
        Sign out
      </button>
    </main>
  );
}
