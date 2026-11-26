import type { ButtonHTMLAttributes } from "react";
import { Spinner } from "./Spinner";

type Variant = "primary" | "secondary" | "ghost" | "danger";

interface Props extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  small?: boolean;
  block?: boolean;
  /** Shows a spinner and blocks clicks while work is in flight. The label stays for screen readers. */
  busy?: boolean;
}

export function Button({ variant = "primary", small, block, busy, className, children, disabled, ...rest }: Props) {
  const classes = ["btn", variant !== "primary" && `btn-${variant}`, small && "btn-sm", block && "btn-block", className]
    .filter(Boolean)
    .join(" ");
  return (
    <button className={classes} disabled={disabled || busy} aria-busy={busy || undefined} {...rest}>
      {busy && <Spinner />}
      {children}
    </button>
  );
}
