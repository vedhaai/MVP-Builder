"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api } from "../../lib/api";

interface Me {
  id: string;
  email: string;
  role: string;
}

export default function DashboardPage() {
  const router = useRouter();
  const [me, setMe] = useState<Me>();

  useEffect(() => {
    api<Me>("/me").then((res) => {
      if (res.ok && res.data) setMe(res.data);
      else router.replace("/login");
    });
  }, [router]);

  async function signOut() {
    await api("/auth/logout", { method: "POST" });
    router.push("/login");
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
