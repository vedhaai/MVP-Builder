import type { ReactNode } from "react";

/** A row in a list: something on the left (avatar, icon, image), two lines of text, something on the right. */
export function ListRow({ leading, title, subtitle, trailing }: { leading?: ReactNode; title: string; subtitle?: string; trailing?: ReactNode }) {
  return (
    <li className="list-row">
      {leading}
      <span className="list-row-text">
        <span className="list-row-title">{title}</span>
        {subtitle && <span className="muted text-sm">{subtitle}</span>}
      </span>
      {trailing && <span className="list-row-trailing">{trailing}</span>}
    </li>
  );
}

export function List({ children, label }: { children: ReactNode; label: string }) {
  return (
    <ul className="list" aria-label={label}>
      {children}
    </ul>
  );
}
