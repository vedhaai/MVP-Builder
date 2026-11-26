export type Theme = "light" | "dark";

const KEY = "theme";

/** The theme the user chose, or the OS preference when they have not chosen. */
export function currentTheme(): Theme {
  const set = document.documentElement.dataset["theme"];
  if (set === "light" || set === "dark") return set;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function applyTheme(theme: Theme): void {
  document.documentElement.dataset["theme"] = theme;
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    /* storage can be blocked; the choice then lasts for this visit only */
  }
}
