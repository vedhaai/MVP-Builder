/* Apply a saved theme before first paint so there is no flash of the wrong theme. */
try {
  var t = localStorage.getItem("theme");
  if (t === "light" || t === "dark") document.documentElement.dataset.theme = t;
} catch (e) {}
