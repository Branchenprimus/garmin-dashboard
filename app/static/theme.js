// Colour themes. Loaded in <head> before the stylesheet applies, so the page never flashes in
// the wrong theme. The palettes themselves are CSS tokens per [data-theme] in app.css; this file
// only picks one and remembers the choice per browser (localStorage "laufanalyse.theme", a key
// of its own: the key and settings entries are never touched).
(function () {
  "use strict";

  const KEY = "laufanalyse.theme";
  const THEMES = [
    { id: "forest", label: "Wald", kind: "dunkel" },
    { id: "one-dark", label: "One Dark", kind: "dunkel" },
    { id: "dracula", label: "Dracula", kind: "dunkel" },
    { id: "nord", label: "Nord", kind: "dunkel" },
    { id: "monokai", label: "Monokai", kind: "dunkel" },
    { id: "solarized-light", label: "Solarized Light", kind: "hell" },
    { id: "github-light", label: "GitHub Light", kind: "hell" },
  ];
  const DEFAULT = "forest";
  const listeners = [];

  function valid(id) {
    return THEMES.some((t) => t.id === id) ? id : DEFAULT;
  }

  function stored() {
    try {
      return valid(JSON.parse(localStorage.getItem(KEY) || "null"));
    } catch (e) {
      return DEFAULT;
    }
  }

  let current = stored();
  document.documentElement.dataset.theme = current;

  function set(id) {
    id = valid(id);
    try { localStorage.setItem(KEY, JSON.stringify(id)); } catch (e) { /* private mode: not kept */ }
    if (window.Account) Account.changed("theme");
    if (id === current) return;
    current = id;
    document.documentElement.dataset.theme = id;
    for (const fn of listeners) fn(id);
  }

  window.Theme = {
    list: THEMES,
    get current() { return current; },
    get light() { return THEMES.find((t) => t.id === current).kind === "hell"; },
    set,
    onChange: (fn) => listeners.push(fn),
  };
})();
