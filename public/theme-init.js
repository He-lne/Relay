// Runs before the app loads so the right theme, colors, font and sizes show immediately (no flash).
// The values are computed and saved by src/lib/theme.ts.
(function () {
  var saved = null;
  try {
    // ?safe-theme skips the saved look entirely (a way out of an unreadable custom theme).
    if (!/[?&]safe-theme\b/.test(location.search)) saved = JSON.parse(localStorage.getItem("relay:appearance:v4") || "null");
  } catch {}
  var theme = (saved && saved.theme) || "system";
  var dark = theme === "dark" || (theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  var root = document.documentElement;
  var lang = "en";
  try {
    lang = localStorage.getItem("relay.locale") || "";
  } catch {}
  if (lang !== "ar" && lang !== "fr") lang = "en";
  root.lang = lang;
  root.dir = lang === "ar" ? "rtl" : "ltr";
  if (dark) root.classList.add("dark");
  root.style.colorScheme = dark ? "dark" : "light";
  if (saved) {
    root.setAttribute("data-boot", ""); // src/lib/theme.ts leaves the painted look alone until the extras chunk has loaded
    root.setAttribute("data-light-theme", saved.lightTheme || "classic");
    root.setAttribute("data-dark-theme", saved.darkTheme || "classic");
    root.setAttribute("data-motion", saved.motion || "on");
    var vars = dark ? saved.dark : saved.light;
    for (var k in vars) root.style.setProperty(k, vars[k]);
    var attrs = saved.attrs || {};
    for (var a in attrs) if (a.indexOf("data-") === 0) root.setAttribute(a, String(attrs[a]));
  }
})();
