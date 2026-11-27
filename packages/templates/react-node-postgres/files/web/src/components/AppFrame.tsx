import type { ReactNode } from "react";
import { NavLink } from "react-router-dom";
import { Avatar } from "./Avatar";
import { Icon, type IconName } from "./Icon";
import { ThemeToggle } from "./ThemeToggle";

export interface NavItem {
  to: string;
  label: string;
  icon: IconName;
}
export interface NavGroup {
  label?: string;
  items: NavItem[];
}

const TITLE = document.title;

interface Props {
  groups: NavGroup[];
  /** Name shown by the avatar. */
  user: string;
  onSignOut: () => void;
  children: ReactNode;
}

/** The signed-in frame: grouped sidebar, a top bar with search, the theme toggle and the account, and the page. */
export function AppFrame({ groups, user, onSignOut, children }: Props) {
  return (
    <div className="frame">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <aside className="frame-side">
        <span className="brand">
          <span className="brand-mark" aria-hidden="true">
            {TITLE.charAt(0).toUpperCase()}
          </span>
          {TITLE}
        </span>
        <nav aria-label="Main" className="frame-nav">
          {groups.map((g, i) => (
            <div key={g.label ?? i} className="frame-group">
              {g.label && <span className="frame-group-label">{g.label}</span>}
              {g.items.map((it) => (
                <NavLink key={it.to} to={it.to} className="frame-link">
                  <Icon name={it.icon} />
                  {it.label}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
      </aside>
      <div className="frame-body">
        <header className="frame-top">
          <label className="frame-search">
            <Icon name="search" />
            <span className="visually-hidden">Search</span>
            <input type="search" placeholder="Search" />
          </label>
          <div className="row">
            <ThemeToggle />
            <Avatar name={user} size="sm" />
            <button type="button" className="btn btn-secondary btn-sm" onClick={onSignOut}>
              Sign out
            </button>
          </div>
        </header>
        <main id="main" className="frame-main">
          {children}
        </main>
      </div>
    </div>
  );
}
