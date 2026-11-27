/** Initials in a circle. The name is the accessible label; pass a size for lists (sm) or headers (lg). */
export function Avatar({ name, size = "md" }: { name: string; size?: "sm" | "md" | "lg" }) {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p.charAt(0).toUpperCase())
    .join("");
  return (
    <span className={`avatar avatar-${size}`} role="img" aria-label={name}>
      {initials || "?"}
    </span>
  );
}
