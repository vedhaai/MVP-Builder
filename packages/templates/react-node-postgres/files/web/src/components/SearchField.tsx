import type { InputHTMLAttributes } from "react";

/** A search box with an icon. The label stays in the DOM (visually hidden) so it is announced. */
export function SearchField({ label, ...rest }: InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  return (
    <label className="search">
      <span className="visually-hidden">{label}</span>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
        <circle cx="11" cy="11" r="7" />
        <path d="M20 20l-3.5-3.5" />
      </svg>
      <input type="search" placeholder={label} {...rest} />
    </label>
  );
}
