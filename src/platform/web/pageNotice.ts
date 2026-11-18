// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// One notice along the top of the web client's page, for something the owner
// has to act on before the page can go on, said in words and done with a tap.
// Nothing here reloads by itself: the page reloads only when it is tapped (the
// owner, 2026-10-31: the app must never blank the screen and reload on its own).
//
// Plain DOM over everything, so it shows on any page: the sign-in page, the
// connecting page, the app, or a page whose app never started. Styled by
// `.page-notices` / `.page-notice` in `index.html`, which load with the page
// itself, before (and without) the app's stylesheet. The same notice for the
// app's own script failing to load is drawn by the guard in `index.html`.
//
// Shown by `app/mobile/phoneLayout.ts` (the screen no longer fits the layout)
// and `watchUpdates` here (a new version replaced this page's files); `main.tsx`
// calls `watchUpdates` and shows a start-up failure.

export type PageNoticeKind = "layout" | "update" | "boot";

/** What the owner reads when a new version replaced the files this page loaded from. */
export const UPDATE_NOTICE = "A new version of Watchman is available. Tap to reload.";

const reload = () => location.reload();

function holder(): HTMLElement {
  let list = document.querySelector<HTMLElement>(".page-notices");
  if (!list) {
    list = document.createElement("div");
    list.className = "page-notices";
    document.body.append(list);
  }
  return list;
}

/**
 * Shows the notice of `kind` (one of each at most; showing it again replaces
 * its text). The whole notice is one button: tapping it runs `onTap`, which
 * reloads the page unless said otherwise.
 */
export function showPageNotice(kind: PageNoticeKind, text: string, onTap: () => void = reload): void {
  const list = holder();
  let notice = list.querySelector<HTMLButtonElement>(`[data-page-notice="${kind}"]`);
  if (!notice) {
    notice = document.createElement("button");
    notice.type = "button";
    notice.className = "page-notice";
    notice.dataset.pageNotice = kind;
    notice.setAttribute("role", "alert");
    list.append(notice);
  }
  notice.textContent = text;
  notice.onclick = onTap;
}

export function hidePageNotice(kind: PageNoticeKind): void {
  document.querySelector(`.page-notices [data-page-notice="${kind}"]`)?.remove();
}

/** The notice of `kind` on screen now, or null. */
export function pageNoticeText(kind: PageNoticeKind): string | null {
  return document.querySelector(`.page-notices [data-page-notice="${kind}"]`)?.textContent ?? null;
}

/**
 * A part of the app that could not be loaded, as each browser words it: after
 * a deploy the page asks for files by their old names, and the server answers
 * with its page (text/html) instead.
 */
const CHUNK_ERRORS = [
  /Failed to fetch dynamically imported module/i, // Chrome, Edge
  /Importing a module script failed/i, // Safari
  /error loading dynamically imported module/i, // Firefox
  /is not a valid JavaScript MIME type/i, // Safari, given the page instead of a script
  /Expected a JavaScript.*module script/i, // Chrome, the same
  /Unable to preload CSS/i, // Vite, a part's stylesheet
];

export function isChunkLoadError(reason: unknown): boolean {
  const message = reason instanceof Error ? reason.message : String(reason ?? "");
  return CHUNK_ERRORS.some((pattern) => pattern.test(message));
}

/**
 * A page that could not be shown at start-up (the sign-in page, the
 * connecting page or the app): a part gone after a deploy is the update
 * notice, anything else says why. Either way a tap loads the page again.
 */
export function showStartFailure(reason: unknown): void {
  if (isChunkLoadError(reason)) {
    showPageNotice("update", UPDATE_NOTICE);
    return;
  }
  const why = reason instanceof Error ? reason.message : String(reason);
  showPageNotice("boot", `Watchman couldn't start (${why}). Tap to try again.`);
}

let watching = false;

/**
 * Says so when a part of the app can no longer be loaded, instead of leaving
 * the page blank or half drawn: Vite reports every failed `import()` of the
 * built app as `vite:preloadError`, and a rejection nobody caught is checked
 * too. Called once by `main.tsx` for the web client.
 */
export function watchUpdates(): void {
  if (watching) return;
  watching = true;
  const update = () => showPageNotice("update", UPDATE_NOTICE);
  window.addEventListener("vite:preloadError", update);
  window.addEventListener("unhandledrejection", (event) => {
    if (isChunkLoadError(event.reason)) update();
  });
}
