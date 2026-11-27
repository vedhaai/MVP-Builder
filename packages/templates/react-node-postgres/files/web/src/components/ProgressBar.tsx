/** Progress from 0 to 100 with a visible value. */
export function ProgressBar({ value, label }: { value: number; label: string }) {
  const pct = Math.max(0, Math.min(100, Math.round(value)));
  return (
    <div className="stack stack-sm">
      <div className="row row-between text-sm">
        <span>{label}</span>
        <span className="muted">{pct}%</span>
      </div>
      <progress className="progress" max={100} value={pct} aria-label={label} />
    </div>
  );
}
