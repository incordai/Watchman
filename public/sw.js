// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// Watchman's service worker, for the web client a phone adds to its home
// screen (`public/manifest.json`). Registered by `src/platform/web/serviceWorker.ts`
// on pages Watchman serves over https or localhost, and on the hosted phone
// app (`--mode phone-link`, under its own base): paths here are relative.
//
// It keeps nothing: the app is no use without the computer it talks to, and
// a kept copy would outlive the next update. It answers a page load the
// network can't, with a page that says so, and shows the engine's Web Push
// notifications (decision cards, crew messages) on a phone that subscribed in
// `src/platform/web/phonePermissions.ts`. The WebSocket (`platform/web/bridge.ts`)
// never passes through a service worker.

const OFFLINE_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#141417">
<title>Watchman</title>
<style>
  html, body { margin: 0; height: 100%; background: #141417; color: #e8e8ec;
    font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { min-height: 100%; display: flex; flex-direction: column; align-items: center;
    justify-content: center; gap: 12px; padding: 24px; box-sizing: border-box; text-align: center; }
  h1 { margin: 0; font-size: 20px; }
  p { margin: 0; max-width: 22rem; color: #9a9aa3; }
  a { margin-top: 8px; padding: 10px 20px; border-radius: 10px; background: #3b82f6;
    color: #fff; text-decoration: none; }
</style>
</head>
<body>
<main>
  <h1>Can't reach your computer</h1>
  <p>Watchman runs on your computer. Check this phone's connection, and that
  your computer is on with Watchman open.</p>
  <a href="./">Try again</a>
</main>
</body>
</html>`;

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

// The engine's push (Inmem `owner_web.rs` push_payload, and the
// crew message in `api/owner_feed.rs`): {title, body, source, tag?}. A decision
// card carries no card text on purpose; its title says what kind it is. A push
// must always show something, so one that can't be read still says Watchman.
self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const title = typeof data.title === "string" && data.title ? data.title : "Watchman";
  const body = typeof data.body === "string" && data.body ? data.body : "Open Watchman to see what needs you.";
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      tag: typeof data.tag === "string" && data.tag ? data.tag : "watchman-decision",
      renotify: true,
      icon: "icon-192.png",
      badge: "icon-192.png",
      data: { url: self.registration.scope },
    }),
  );
});

// A tap opens the app, or brings the open one forward.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || self.registration.scope;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
      for (const client of windows) {
        if (client.url.startsWith(self.registration.scope) && "focus" in client) return client.focus();
      }
      return self.clients.openWindow(url);
    }),
  );
});

self.addEventListener("fetch", (event) => {
  if (event.request.mode !== "navigate") return;
  event.respondWith(
    fetch(event.request).catch(
      () =>
        new Response(OFFLINE_PAGE, {
          status: 503,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        }),
    ),
  );
});
