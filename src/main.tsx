// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// First: in a browser this stands in for Tauri before anything calls it.
import "./platform/web/install";
import React, { useLayoutEffect } from "react";
import ReactDOM from "react-dom/client";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { AppErrorBoundary } from "./app/AppErrorBoundary";
import { showMainWindow, whenMemoryReady } from "./app/engineGate";
import {
  activateWindowAppearance,
  initAppearance,
} from "./features/settings/model/appearance";
import { initSounds } from "./features/settings/model/sounds";
import {
  abortQuit,
  askQuitConfirmation,
  commitQuit,
  loadBootWorkspace,
  reportQuitPoll,
} from "./app/model/appLifecycle";
import { homeDir } from "./platform/tauri/fs";
import { setHomeDir } from "./shared/lib/paths";
import { installNativeContextMenuGuard } from "./shared/lib/nativeContextMenu";
import { consumeInstalledUpdate } from "./app/model/updateNotice";
import { settleInstallStamp } from "./app/model/installStamp";
import { initializeProviderBinaryPaths } from "./features/providers/model/providerBinaryPaths";
import {
  isWebClient,
  onSignInRequest,
  PHONE_LINK_BUILD,
  signInRequest,
  whenSignedIn,
} from "./platform/web/mode";
import { whenLinkStatus } from "./platform/link/linkStatus";
import { registerServiceWorker } from "./platform/web/serviceWorker";
import { followLayoutChanges, isPhoneMode } from "./app/mobile/phoneLayout";
import { showStartFailure, watchUpdates } from "./platform/web/pageNotice";
import { initPrefsSync } from "./platform/web/prefsSync";
import "./styles/index.css";

performance.mark("watchman:bootstrap");

/** The web client on a phone: the same app, laid out for it (`app/mobile`). */
const phone = isPhoneMode();
if (isWebClient()) {
  followLayoutChanges(phone);
  // A part of the app gone after a deploy says so (`platform/web/pageNotice.ts`).
  watchUpdates();
}

/**
 * A page that could not be shown (the sign-in page, the connecting page or
 * the app itself) says why in a notice, instead of leaving the splash up on a
 * black screen; tapping it loads the page again.
 */
function bootFailed(reason: unknown) {
  console.error("[watchman] start-up failed", reason);
  if (isWebClient()) showStartFailure(reason);
}

function dismissBootSplash() {
  const splash = document.getElementById("boot-splash");
  if (!splash || splash.dataset.dismissed === "1") return;
  splash.dataset.dismissed = "1";
  const fade = () => {
    // The window's native glass; a phone has none to switch on. The desktop
    // window turned it on at boot (`bootDesktop`), so this call is a no-op there.
    if (!phone) activateWindowAppearance();
    splash.classList.add("boot-splash-out");
    window.setTimeout(() => {
      splash.remove();
      performance.mark("watchman:ui-ready");
      performance.measure("watchman:navigation-to-ui", {
        start: 0,
        end: "watchman:ui-ready",
      });
    }, 180);
  };
  // useLayoutEffect runs before paint. Two frames later the app is on
  // screen, so the fade reveals the UI, not an empty window.
  requestAnimationFrame(() => {
    requestAnimationFrame(fade);
  });
}

function BootGate({ children }: { children: React.ReactNode }) {
  useLayoutEffect(() => {
    dismissBootSplash();
  }, []);
  return children;
}

/** One root: the web client's sign-in page first, then the app over it. */
let reactRoot: ReactDOM.Root | null = null;
function root(): ReactDOM.Root {
  reactRoot ??= ReactDOM.createRoot(
    document.getElementById("root") as HTMLElement,
  );
  return reactRoot;
}

// In a browser with no device token yet, the bridge (`platform/web/install.ts`)
// waits for one, and so does everything below that calls the app. Ask for it:
// at once on the local network, and in the phone-link build once it knows no
// pairing is kept (`platform/link/linkBoot.ts`), again after a bad link.
function showSignIn(signIn: NonNullable<ReturnType<typeof signInRequest>>) {
  const page =
    signIn.kind === "link"
      ? import("./app/web/LinkSignIn").then(({ LinkSignIn }) => (
          <LinkSignIn message={signIn.message} onLink={signIn.provide} />
        ))
      : import("./app/web/WebSignIn").then(({ WebSignIn }) => (
          <WebSignIn message={signIn.message} onToken={signIn.provide} />
        ));
  void page
    .then((element) => {
      root().render(
        <React.StrictMode>
          <BootGate>{element}</BootGate>
        </React.StrictMode>,
      );
    })
    .catch(bootFailed);
}
const signIn = signInRequest();
if (signIn) showSignIn(signIn);
onSignInRequest(showSignIn);

// Set once the app is rendered, so a later screen never takes its place.
let appRendered = false;

// The phone-link build, once paired: until the app is up, say how the link to
// the desktop is doing instead of spinning (`app/web/LinkConnecting.tsx`,
// `platform/link/linkStatus.ts`). The app's first calls wait on that link.
if (PHONE_LINK_BUILD && isWebClient()) {
  void whenLinkStatus().then((watch) =>
    import("./app/web/LinkConnecting").then(({ LinkConnecting }) => {
      if (appRendered) return;
      root().render(
        <React.StrictMode>
          <BootGate>
            <LinkConnecting watch={watch} />
          </BootGate>
        </React.StrictMode>,
      );
    }),
  ).catch(bootFailed);
}

registerServiceWorker();

// A phone runs the same app, laid out for its screen (`app/mobile/phoneLayout.ts`).
document.documentElement.classList.toggle("is-phone", phone);
// The main window first checks that its saved state belongs to this install's
// app data (`app/model/installStamp.ts`); state left by a removed install is
// dropped and the page reloads, so nothing below reads it.
if (!isWebClient() && getCurrentWebviewWindow().label === "main") {
  void settleInstallStamp().then((reloading) => {
    if (!reloading) bootDesktop();
  });
} else {
  bootDesktop();
}

function bootDesktop() {
  // Let local boot IPC overlap loading/evaluating the workspace UI.
  const appLoaded = import("./app/App");

  initAppearance();
  initSounds();
  // The loading screen is drawn by now, so the window comes up showing it, and
  // stays on it until memory answers (`app/engineGate.ts`).
  if (!isWebClient() && getCurrentWebviewWindow().label === "main") showMainWindow();
  // In a browser the page menu is the browser's own, so only the desktop
  // webview hides it.
  if (!isWebClient()) installNativeContextMenuGuard();
  // Prime the real home directory before the first render so every `~/` file
  // reference resolves consistently. The IPC call is local and failures remain
  // best-effort, falling back to inference from a session's cwd.
  const homeDirPrimed = homeDir()
    .then(setHomeDir)
    .catch(() => {});
  const providerBinaryPathsPrimed = initializeProviderBinaryPaths().catch(
    () => undefined,
  );

  void listen<number>("quit_poll", (event) => {
    void reportQuitPoll(event.payload);
  });
  // Scoped to this window on purpose: a global `listen` is registered as `Any`,
  // which Tauri matches for every event regardless of the emitter's target, so
  // one dialog would become one per window.
  void getCurrentWebviewWindow().listen<{ id: number; inFlight: number }>(
    "quit_confirm",
    (event) => {
      void askQuitConfirmation(event.payload.id, event.payload.inFlight);
    },
  );
  void listen<number>("quit_commit", (event) => {
    void commitQuit(event.payload);
  });
  void listen("quit_aborted", () => {
    abortQuit();
  });

  void Promise.all([
    homeDirPrimed,
    providerBinaryPathsPrimed,
    loadBootWorkspace(),
    appLoaded,
    // In a browser still on the sign-in page, the app waits for the token:
    // rendering it now would take that page away before the bridge can
    // connect, and every call would wait forever (`platform/web/install.ts`).
    // Settled at once in the desktop window and once a token is stored.
    whenSignedIn(),
    // The desktop app renders once every API it starts on has answered 200, so
    // nothing fails against a memory engine that is still opening its stores.
    isWebClient() ? undefined : whenMemoryReady(),
  ]).then(
    ([
      ,
      ,
      { windowTransfer, resumed, history, historyCwd },
      { default: App },
    ]) => {
      performance.mark("watchman:workspace-ready");
      void initPrefsSync();
      const installedUpdate = windowTransfer ? null : consumeInstalledUpdate();
      appRendered = true;
      root().render(
        <React.StrictMode>
          <BootGate>
            {/* Inside BootGate, so a first-render error still dismisses the splash. */}
            <AppErrorBoundary>
              <App
                windowTransfer={windowTransfer}
                resumed={resumed}
                installedUpdate={installedUpdate}
                history={history}
                historyCwd={historyCwd}
              />
            </AppErrorBoundary>
          </BootGate>
        </React.StrictMode>,
      );
      // The first time an installed Watchman opens: start with the computer,
      // notifications, the microphone (app/systemSetup.ts). Once, from the main window.
      if (!isWebClient() && !windowTransfer && getCurrentWebviewWindow().label === "main") {
        void import("./app/systemSetup").then(({ runSystemSetup, watchEngineSetup }) => {
          void runSystemSetup();
          // An error card when the engine's launch setup left an agent unconnected.
          void watchEngineSetup();
        });
      }
    },
  ).catch(bootFailed);
}
