import { NavLink } from "react-router-dom";

export interface BottomNavItem {
  to: string;
  label: string;
}

/** A floating pill navigation for phones. Shown below 40rem; the header nav carries larger screens. */
export function BottomNav({ items }: { items: BottomNavItem[] }) {
  return (
    <nav className="bottom-nav" aria-label="Primary">
      {items.map((item) => (
        <NavLink key={item.to} to={item.to} className="bottom-nav-link">
          {item.label}
        </NavLink>
      ))}
    </nav>
  );
}
