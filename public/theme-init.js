"use strict";
// Runs before CSS: keep the saved appearance without a light-theme flash.
(() => {
  let p = {};
  try {
    p = JSON.parse(localStorage.getItem("sg.preferences.v3") || "{}");
  } catch {}
  const dark =
    p.theme === "dark" ||
    (!["dark", "light"].includes(p.theme) &&
      matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.documentElement.dataset.motion =
    p.motion === "reduced" ||
    matchMedia("(prefers-reduced-motion: reduce)").matches
      ? "reduced"
      : "full";
})();
