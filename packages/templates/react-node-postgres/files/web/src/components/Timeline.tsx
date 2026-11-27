export interface TimelineItem {
  id: string;
  title: string;
  detail?: string;
  time?: string;
  status: "done" | "waiting";
}

/** A vertical timeline: a status dot per item, text and a time. Status is also written out for screen readers. */
export function Timeline({ items, label }: { items: TimelineItem[]; label: string }) {
  return (
    <ol className="timeline" aria-label={label}>
      {items.map((item) => (
        <li key={item.id} className={`timeline-item timeline-${item.status}`}>
          <span className="timeline-dot" aria-hidden="true" />
          <span className="list-row-text">
            <span className="list-row-title">
              {item.title} <span className="visually-hidden">({item.status === "done" ? "done" : "waiting"})</span>
            </span>
            {item.detail && <span className="muted text-sm">{item.detail}</span>}
          </span>
          {item.time && <span className="muted text-sm">{item.time}</span>}
        </li>
      ))}
    </ol>
  );
}
