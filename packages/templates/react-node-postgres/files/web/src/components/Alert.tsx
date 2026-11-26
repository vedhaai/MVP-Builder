import type { ReactNode } from "react";

type Tone = "error" | "success" | "warning" | "info";

/** Errors interrupt (role=alert); the other tones are announced politely. */
export function Alert({ tone = "info", children }: { tone?: Tone; children: ReactNode }) {
  return (
    <div className={`alert alert-${tone}`} role={tone === "error" ? "alert" : "status"}>
      {children}
    </div>
  );
}
