import type { ReactNode } from "react";
import { Icon, type IconName } from "./Icon";

interface Trend {
  /** For example "12%". */
  value: string;
  direction: "up" | "down";
}

/** One number that matters: an icon tile, an optional trend chip, a label and the value. Group several in a .grid. */
export function StatCard({
  label,
  value,
  hint,
  icon,
  trend,
}: {
  label: string;
  value: ReactNode;
  hint?: string;
  icon?: ReactNode | IconName;
  trend?: Trend;
}) {
  return (
    <div className="card stat">
      <div className="stat-head">
        {icon && (
          <span className="stat-icon" aria-hidden="true">
            {typeof icon === "string" ? <Icon name={icon as IconName} /> : icon}
          </span>
        )}
        {trend && (
          <span className={`trend trend-${trend.direction}`}>
            <Icon name={trend.direction} size={14} />
            <span className="visually-hidden">{trend.direction === "up" ? "Up" : "Down"} </span>
            {trend.value}
          </span>
        )}
      </div>
      <span className="muted text-sm">{label}</span>
      <span className="stat-value">{value}</span>
      {hint && <span className="field-hint">{hint}</span>}
    </div>
  );
}
