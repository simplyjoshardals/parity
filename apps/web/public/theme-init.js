/* global document, window */
// Runs before first paint (a blocking script in <head>) so a visitor on "system" never sees the
// wrong theme flash. Cookie name and values must match lib/theme/theme.ts (tested). Plain
// JavaScript on purpose: it is served as-is, not bundled, so it uses no syntax newer than 2019.
(function () {
  var root = document.documentElement;
  try {
    var match = document.cookie.match(/(?:^|;\s*)parity-theme=([^;]*)/);
    var preference = match ? match[1] : "";
    if (preference === "light" || preference === "dark") {
      root.setAttribute("data-theme", preference);
      return;
    }
    var dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    root.setAttribute("data-theme", dark ? "dark" : "light");
  } catch {
    root.setAttribute("data-theme", "light");
  }
})();
