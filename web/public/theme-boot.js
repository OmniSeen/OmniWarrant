/*
 * Sets the dashboard's theme before the page is first drawn, so a saved light theme does not start dark and flip once
 * the app has loaded.
 *
 * web/index.html loads this as a plain script at the top of <head>, ahead of the styles. It is a file of its own, not an
 * inline script, because the page's Content-Security-Policy allows scripts from this origin only. It only reads: the
 * choice is saved by the app (web/src/App.tsx). It repeats the rules of web/src/theme.ts, and tests/web/theme-boot.test.ts
 * runs both against the same cases so they stay in step.
 */
(() => {
  // What index.html ships with, and what a first run, an unknown saved value or a browser without storage gets.
  let theme = "dark";
  try {
    const saved = localStorage.getItem("omniwarrant-theme");
    if (saved === "light") theme = "light";
    else if (saved === "system") theme = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  } catch {
    // Storage or the media query is not available here: the default stands, as it does in the app.
  }
  document.documentElement.setAttribute("data-theme", theme);
})();
