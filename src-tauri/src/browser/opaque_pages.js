// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// Start script of every Watchman browser tab's page (tabs.rs `build`). Tab pages are built see-through, so
// Watchman Whiteboard shows the app behind it (the owner, 2026-11-17: the same glass as the main app). Every other
// page gets the browser's normal background here, first in the page, so a site's own background still wins and no
// site is ever see-through. The board is a page on this computer whose hash says wm=1 and glass=1
// (src/features/browser/model/boardLook.ts); glass can change while it is open, so a hash change looks again.
// Tested in src/features/browser/model/boardLook.test.ts.
(() => {
  const LOOPBACK = ["127.0.0.1", "localhost", "[::1]"];
  const style = document.createElement("style");
  style.setAttribute("data-watchman-opaque", "");
  style.textContent = ":root{background:Canvas}";
  const seeThroughBoard = () => {
    const params = new URLSearchParams(String(location.hash || "").slice(1));
    return LOOPBACK.includes(location.hostname) && params.get("wm") === "1" && params.get("glass") === "1";
  };
  const place = () => {
    if (seeThroughBoard()) {
      style.remove();
    } else if (!style.isConnected && document.documentElement) {
      document.documentElement.prepend(style);
    }
  };
  place();
  if (!style.isConnected && !seeThroughBoard()) document.addEventListener("DOMContentLoaded", place, { once: true });
  window.addEventListener("hashchange", place);
})();
