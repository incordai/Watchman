// First: in a browser this stands in for Tauri before anything calls it.
import "./platform/web/install";
import React, { useLayoutEffect } from "react";
import ReactDOM from "react-dom/client";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { AppErrorBoundary } from "./app/AppErrorBoundary";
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
import { consumeInstalledUpdate } from "./app/model/updateNotice";
import { initializeProviderBinaryPaths } from "./features/providers/model/providerBinaryPaths";
import { isWebClient, signInRequest, whenSignedIn } from "./platform/web/mode";
import { registerServiceWorker } from "./platform/web/serviceWorker";
import { wantsPhoneLayout } from "./app/mobile/phoneLayout";
import "./styles/index.css";

performance.mark("watchman:bootstrap");

/** The phone app: the web client on a narrow screen (`app/mobile`). */
const phone = isWebClient() && wantsPhoneLayout();

function dismissBootSplash() {
  const splash = document.getElementById("boot-splash");
  if (!splash || splash.dataset.dismissed === "1") return;
  splash.dataset.dismissed = "1";
  const fade = () => {
    // The window's native glass; a phone has none to switch on.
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
  // screen, so the fade reveals UI instead of the desktop blur.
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
// waits for one, and so does everything below that calls the app. Ask for it.
const signIn = signInRequest();
if (signIn) {
  void import("./app/web/WebSignIn").then(({ WebSignIn }) => {
    root().render(
      <React.StrictMode>
        <BootGate>
          <WebSignIn message={signIn.message} onToken={signIn.provide} />
        </BootGate>
      </React.StrictMode>,
    );
  });
}

registerServiceWorker();

if (phone) bootPhone();
else bootDesktop();

/**
 * The phone app needs none of the desktop's start-up: no home directory, no
 * provider paths, no saved workspace, no quit dialogs. Each of those is a
 * command the web bridge doesn't carry, so asking would only fill the
 * "not in the web client yet" card.
 */
function bootPhone() {
  const appLoaded = import("./app/mobile/PhoneApp");
  void Promise.all([whenSignedIn(), appLoaded]).then(([, { PhoneApp }]) => {
    root().render(
      <React.StrictMode>
        <BootGate>
          <AppErrorBoundary>
            <PhoneApp />
          </AppErrorBoundary>
        </BootGate>
      </React.StrictMode>,
    );
  });
}

function bootDesktop() {
  // Let local boot IPC overlap loading/evaluating the workspace UI.
  const appLoaded = import("./app/App");

  initAppearance();
  initSounds();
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
  ]).then(
    ([
      ,
      ,
      { windowTransfer, resumed, history, historyCwd },
      { default: App },
    ]) => {
      performance.mark("watchman:workspace-ready");
      const installedUpdate = windowTransfer ? null : consumeInstalledUpdate();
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
    },
  );
}
