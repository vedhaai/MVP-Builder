import type { ReactNode } from "react";

/** One number that matters, with a label and an optional hint. Group several in a .grid. */
export function StatCard({ label, value, hint, icon }: { label: string; value: ReactNode; hint?: string; icon?: ReactNode }) {
  return (
    <div className="card stat">
      {icon && (
        <span className="stat-icon" aria-hidden="true">
          {icon}
        </span>
      )}
      <span className="muted text-sm">{label}</span>
      <span className="stat-value">{value}</span>
      {hint && <span className="field-hint">{hint}</span>}
    </div>
  );
}
