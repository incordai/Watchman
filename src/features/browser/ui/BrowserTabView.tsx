// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowLeft,
  Camera,
  ChevronRight,
  CursorMagicSelection,
  Monitor,
  RefreshCw,
  RotateClockwise,
  Smartphone,
  Tablet,
} from "../../../shared/ui/icons";
import { appLog } from "../../../shared/appLog";
import { IS_MAC } from "../../../platform/tauri/platform";
import { usePageRoom, useRegisteredNativeView } from "../../../shared/lib/nativeOverlay";
import { SCHEME_CHANGE_EVENT } from "../../settings/model/appearance";
import { requestAddToChat } from "../../sessions/model/quoteDraft";
import type { TerminalMetaPatch } from "../../terminal/model/terminalTab";
import { isBoardLink } from "../model/boardLook";
import { reportError } from "../../notifications/model/errorNotices";
import { frozenLayout, useFrozenPicture } from "../model/frozenPage";
import { targetFor } from "../model/searchHome";
import { IncordSearchHome } from "./IncordSearchHome";
import { rememberBoardLink, setBoardVisible } from "../../whiteboard/model/boardVoice";
import {
  AGENT_BROWSER_VIEW_EVENT,
  BROWSER_PICKER_EVENT,
  BROWSER_SCREENSHOT_SHORTCUT_EVENT,
  BROWSER_TAB_EVENT,
  FOCUS_BROWSER_ADDRESS_EVENT,
  linkPlace,
  openInSystemBrowser,
  pickerAction,
  type PickerState,
  browserCapability,
  browserTab,
  captureBrowserScreenshot,
  lastDeviceView,
  noteShownBrowserTab,
  rememberDeviceView,
  shownBrowserTab,
  toLogical,
  turned,
  type AgentBrowserView,
  type BrowserAction,
  type BrowserCapability,
  type DeviceView,
} from "../model/browserTabs";

type TabState = { id: string; url: string | null; title: string | null };

/**
 * A Watchman Browser tab (`layout.ts` isBrowserTab, drawn by `FilePane.tsx`):
 * Watchman's browser bar (back, forward, reload, the address, the device views
 * and Pick element) over an empty box that the page, a child webview, is laid
 * over (`model/browserTabs.ts`, `src-tauri/src/browser/tabs.rs`). The page is
 * hidden while this tab isn't shown or one of Watchman's overlays covers it
 * (`shared/lib/nativeOverlay.ts`), and closed with the tab. On Linux the box
 * says why the page is in its own window, and the bar drives that window.
 */
export function BrowserTabView({
  id,
  url,
  visible,
  onMetaChange,
}: {
  id: string;
  url: string;
  visible: boolean;
  onMetaChange?: (patch: TerminalMetaPatch) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const address = useRef<HTMLInputElement>(null);
  // The Incord X search page's box, which takes the cursor in a new tab (`IncordSearchHome.tsx`).
  const searchBox = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(url);
  const [view, setView] = useState<DeviceView>(lastDeviceView);
  const [capability, setCapability] = useState<BrowserCapability | null>(null);
  const [opened, setOpened] = useState(false);
  // Disable repeat captures while this tab is waiting for its native picture.
  const [capturing, setCapturing] = useState(false);
  const capturePending = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [scale, setScale] = useState(1);
  const [picker, setPicker] = useState<PickerState>({ minimised: false, picking: false });
  // The page keeps clear of what the app draws over it, hiding only when it can't.
  const insets = usePageRoom(box, visible && opened);
  // The page that has to go under an overlay is drawn first and the box shows that picture, so it is never blank
  // (`model/frozenPage.ts`); it stays shown while the picture is made.
  const frozen = useFrozenPicture(visible && opened && insets === null, () => browserTab.picture(id));
  const shown = visible && (insets !== null || frozen.pending);
  // Capture the page at its current size when an overlay needs to hide it.
  // Re-expanding to the entire host during capture could cover another notice.
  const lastInsets = useRef(insets);
  if (insets) lastInsets.current = insets;
  const liveInsets = lastInsets.current;
  // While the page is shown, tooltips keep out of its box: the native page sits above every HTML overlay.
  useRegisteredNativeView(box, liveInsets, shown && opened);
  const meta = useRef(onMetaChange);
  meta.current = onMetaChange;

  useEffect(() => {
    void browserCapability().then(setCapability);
    void getCurrentWindow()
      .scaleFactor()
      .then(setScale, () => undefined);
  }, []);

  // A board's tab: its link (with the board's token) is where hands-free's voice goes in Whiteboard mode
  // (whiteboard/model/boardVoice.ts). Any other link is left alone.
  useEffect(() => rememberBoardLink(url), [url]);
  useEffect(() => {
    if (!visible || !isBoardLink(url)) return;
    setBoardVisible(url, true);
    return () => setBoardVisible(url, false);
  }, [url, visible]);

  const area = useCallback(() => {
    const rect = box.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0, width: 0, height: 0 };
    const inset = liveInsets ?? { left: 0, top: 0, right: 0, bottom: 0 };
    return toLogical(
      {
        left: rect.left + inset.left,
        top: rect.top + inset.top,
        width: rect.width - inset.left - inset.right,
        height: rect.height - inset.top - inset.bottom,
      },
      scale,
    );
  }, [scale, liveInsets]);

  // The address last asked for, so a page that would not open can be sent to the system browser.
  const attempted = useRef("");
  const go = useCallback(
    (target: string) => {
      if (!target.trim()) return;
      setError(null);
      const where = area();
      attempted.current = target;
      // The site only: the path and query of an address can carry a token or a page's title.
      appLog("browser.open", `${id} ${view} shown=${shown} area=${Math.round(where.x)},${Math.round(where.y)} ${Math.round(where.width)}x${Math.round(where.height)} scale=${scale} ${linkPlace(target)}`);
      browserTab.open(id, target, where, shown, view).then(
        () => {
          appLog("browser.opened", id);
          setOpened(true);
        },
        (reason) => {
          appLog("browser.open_failed", `${id} ${String(reason)}`);
          setError(String(reason));
        },
      );
    },
    // `shown` and `view` are read when the address is entered.
    [id, area, shown, view, scale],
  );

  // Watchman Whiteboard follows the app's theme while it is open: the same link again carries the new scheme in
  // its hash (`browserTabs.ts` tabAddress), and a hash change moves the page without reloading it.
  useEffect(() => {
    const resend = () => {
      if (opened && isBoardLink(attempted.current)) go(attempted.current);
    };
    window.addEventListener(SCHEME_CHANGE_EVENT, resend);
    return () => window.removeEventListener(SCHEME_CHANGE_EVENT, resend);
  }, [opened, go]);

  // A page that is open but hidden because the app draws over its box is the commonest
  // reason a tab looks empty: say so in the log, once per change.
  useEffect(() => {
    if (opened && visible && insets === null) appLog("browser.page_hidden", `${id}: something the app draws covers the page's box`);
  }, [id, opened, visible, insets]);

  // A tab made with no address (the title-bar icon) is waiting for one: the
  // Incord X search box takes the cursor (the Address box where the page has
  // none), with what is in it selected, so the owner can type at once and sees
  // where. Deferred a frame so the pane that activation focuses does not take it back.
  useEffect(() => {
    if (!visible || url || opened) return;
    const takeCursor = () =>
      requestAnimationFrame(() => {
        const box = searchBox.current ?? address.current;
        if (!box) return;
        box.focus();
        box.select();
        appLog("browser.address_focused", id);
      });
    let frame = takeCursor();
    // The title-bar icon again while this tab is still waiting: back to its box
    // (`App.tsx` openBrowserTab), not a second empty tab.
    const again = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== id) return;
      cancelAnimationFrame(frame);
      frame = takeCursor();
    };
    window.addEventListener(FOCUS_BROWSER_ADDRESS_EVENT, again);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener(FOCUS_BROWSER_ADDRESS_EVENT, again);
    };
  }, [id, visible, url, opened]);

  // The tab's first address (a link, the agent's browser.open).
  const first = useRef(url);
  useEffect(() => {
    if (!first.current || !capability) return;
    const target = first.current;
    first.current = "";
    go(target);
  }, [capability, go]);

  // The page follows the box, and hides with the tab or under an overlay.
  useEffect(() => {
    const node = box.current;
    if (!opened || !node || !capability?.tabs) return;
    const place = () => void browserTab.place(id, area(), shown).catch(() => undefined);
    place();
    const observer = new ResizeObserver(place);
    observer.observe(node);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [id, opened, shown, capability, area]);

  useEffect(() => {
    if (visible) noteShownBrowserTab(id, true);
  }, [id, visible]);

  useEffect(
    () => () => {
      noteShownBrowserTab(id, false);
      void browserTab.close(id).catch(() => undefined);
    },
    [id],
  );

  // The page's picker, as the backend polls it: the icon in the bar below.
  useEffect(() => {
    const unlisten = listen<PickerState & { id: string }>(BROWSER_PICKER_EVENT, ({ payload }) => {
      if (payload.id === id) setPicker({ minimised: payload.minimised, picking: payload.picking });
    });
    return () => void unlisten.then((stop) => stop());
  }, [id]);

  useEffect(() => {
    const unlisten = listen<TabState>(BROWSER_TAB_EVENT, ({ payload }) => {
      if (payload.id !== id) return;
      if (payload.url) {
        if (document.activeElement !== address.current) setText(payload.url);
        meta.current?.({ url: payload.url });
      }
      if (payload.title != null) meta.current?.({ title: payload.title });
    });
    return () => void unlisten.then((stop) => stop());
  }, [id]);

  const act = (action: BrowserAction) => void browserTab.go(id, action).catch((reason) => setError(String(reason)));

  // The toolbar and the native page's shortcut share one capture action.
  const canCapture = visible && opened && insets !== null && capability?.tabs === true;
  const screenshot = useCallback(() => {
    // A background workspace can stay mounted under the Chat page.
    if (!canCapture || capturePending.current || box.current?.closest("[inert], [hidden]")) return;
    capturePending.current = true;
    setCapturing(true);
    setError(null);
    void captureBrowserScreenshot(id)
      .then((path) => requestAddToChat("", "plain", [path], { browserTabId: id }))
      .catch((reason) => reportError(`browser:screenshot:${id}`, "Could not attach the Browser screenshot", { say: "The screenshot was not added to your message. Take it again.", details: String(reason) }))
      .finally(() => {
        capturePending.current = false;
        setCapturing(false);
      });
  }, [canCapture, id]);

  // A shortcut received from the native page applies only to its own tab.
  useEffect(() => {
    if (!canCapture) return;
    const stop = listen<string | null>(BROWSER_SCREENSHOT_SHORTCUT_EVENT, ({ payload }) => {
      // macOS's native menu addresses the window. Its last shown Browser
      // tab is the target when the menu has no individual tab id.
      if ((payload ?? shownBrowserTab()) === id) screenshot();
    });
    return () => { void stop.then((unlisten) => unlisten()); };
  }, [canCapture, id, screenshot]);

  const chooseView = (next: DeviceView): Promise<void> => {
    const before = view;
    setView(next);
    rememberDeviceView(next);
    setError(null);
    if (!opened) return Promise.resolve();
    // The page stayed as it was (`tabs.rs` replace_page), and the bar says so.
    return browserTab.view(id, next).catch((reason) => {
      setView(before);
      setError(String(reason));
      throw reason;
    });
  };
  const choose = (next: DeviceView) => void chooseView(next).catch(() => undefined);

  // An agent's browser.view changes the view through the bar's own state, so the bar
  // shows it and the next tab starts there (`useOrchestrationHost.ts`, `browserTabs.ts`
  // setBrowserTabView); the agent hears whether the page reopened.
  const chooseRef = useRef(chooseView);
  chooseRef.current = chooseView;
  useEffect(() => {
    const onAgentView = (event: Event) => {
      const request = (event as CustomEvent<AgentBrowserView>).detail;
      if (request?.id === id) request.done = chooseRef.current(request.view);
    };
    window.addEventListener(AGENT_BROWSER_VIEW_EVENT, onAgentView);
    return () => window.removeEventListener(AGENT_BROWSER_VIEW_EVENT, onAgentView);
  }, [id]);

  const ipad = view === "ipad" || view === "ipad-landscape";
  const pickerButton = pickerAction(picker);
  return (
    <div className="flex h-full min-h-0 flex-col" data-browser-tab={id}>
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-content/10 px-2 text-[12px]">
        <BarButton label="Back" onClick={() => act("back")}>
          <ArrowLeft className="size-3.5" />
        </BarButton>
        <BarButton label="Forward" onClick={() => act("forward")}>
          <ChevronRight className="size-3.5" />
        </BarButton>
        <BarButton label="Reload" onClick={() => act("reload")}>
          <RefreshCw className="size-3.5" />
        </BarButton>
        <input
          ref={address}
          value={text}
          spellCheck={false}
          aria-label="Address"
          placeholder="Enter an address, e.g. localhost:5173"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            // Words, not an address, are searched (`model/searchHome.ts` targetFor).
            if (event.key === "Enter") go(targetFor(text) ?? text);
          }}
          className="h-6 min-w-0 flex-1 rounded-md border border-content/10 bg-content/5 px-2 text-content outline-none focus:border-accent/60"
        />
        <div role="radiogroup" aria-label="Device view" className="flex items-center gap-0.5">
          <BarButton label="Phone (390×844)" on={view === "phone"} onClick={() => choose("phone")}>
            <Smartphone className="size-3.5" />
          </BarButton>
          <BarButton label="iPad (820×1180)" on={ipad} onClick={() => choose(ipad ? view : "ipad")}>
            <Tablet className={`size-3.5 ${view === "ipad-landscape" ? "rotate-90" : ""}`} />
          </BarButton>
          {ipad ? (
            <BarButton label="Turn the iPad" onClick={() => choose(turned(view))}>
              <RotateClockwise className="size-3.5" />
            </BarButton>
          ) : null}
          <BarButton label="Desktop (the tab's size)" on={view === "desktop"} onClick={() => choose("desktop")}>
            <Monitor className="size-3.5" />
          </BarButton>
        </div>
        {/* A separate browser window has no embedded tab viewport to capture. */}
        {capability?.tabs ? (
          <BarButton
            label={capturing ? "Capturing page…" : `Attach page screenshot (${IS_MAC ? "Option" : "Alt"}+Shift+S)`}
            disabled={!canCapture || capturing}
            onClick={screenshot}
          >
            <Camera className="size-3.5" />
          </BarButton>
        ) : null}
        <BarButton label={pickerButton.label} on={picker.picking} onClick={() => act(pickerButton.action)}>
          <span className="relative grid place-items-center">
            <CursorMagicSelection className="size-3.5" />
            {picker.minimised ? (
              <span data-picker-minimised className="absolute -right-1 -top-1 size-1.5 rounded-full bg-accent" />
            ) : null}
          </span>
        </BarButton>
      </div>
      <div ref={box} data-native-browser-page={visible && opened && capability?.tabs ? "" : undefined} className="relative min-h-0 flex-1">
        {frozen.picture && visible ? <FrozenPage picture={frozen.picture} view={view} scale={scale} /> : null}
        {capability && !capability.tabs ? (
          <p className="p-6 text-[12px] text-content/55">{capability.note}</p>
        ) : !opened && !url ? (
          // A new tab with no address yet: the Incord X search page (the owner, 2026-11-22).
          <IncordSearchHome
            ref={searchBox}
            onOpen={(target) => {
              setText(target);
              go(target);
            }}
            // The AI icon: the words go to the AI chat, started from this tab (`quoteDraft.ts` requestAddToChat).
            onAsk={(words) => requestAddToChat(words, "plain", [], { browserTabId: id })}
          />
        ) : !opened ? (
          <div role="status" data-browser-empty className="p-6 text-[13px] text-content/70">
            <p className="font-medium text-content">Opening the page…</p>
          </div>
        ) : null}
        {error ? (
          <div className="absolute bottom-2 left-2 flex items-center gap-3 text-[12px] text-red-400">
            <p>{error}</p>
            {!opened && attempted.current ? (
              <button
                type="button"
                data-open-in-system
                className="text-content/70 underline hover:text-content"
                onClick={() => {
                  appLog("link.system_from_tab", `${id} ${linkPlace(attempted.current)}`);
                  void openInSystemBrowser(attempted.current).catch((reason) => setError(String(reason)));
                }}
              >
                Open in the system browser
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/**
 * The page as it was drawn when an overlay took its place (`model/frozenPage.ts`): HTML, so the overlay draws over it,
 * where the native page would hide it. It takes no pointer and is gone the moment the page is shown again.
 */
function FrozenPage({ picture, view, scale }: { picture: string; view: DeviceView; scale: number }) {
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const layout = natural ? frozenLayout(view, natural, scale) : null;
  return (
    <div
      data-browser-frozen
      aria-hidden
      className={`pointer-events-none absolute inset-0 overflow-hidden ${layout?.centred ? "grid place-items-center" : ""}`}
    >
      <img
        alt=""
        src={picture}
        draggable={false}
        onLoad={(event) => setNatural({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
        style={layout ? { width: layout.width, height: layout.height } : { visibility: "hidden" }}
        className="max-w-none select-none"
      />
    </div>
  );
}

/** One Browser toolbar action, optionally disabled while its operation runs. */
function BarButton({
  label,
  on = false,
  disabled = false,
  onClick,
  children,
}: {
  label: string;
  on?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={on}
      disabled={disabled}
      onClick={onClick}
      className={`grid size-6 shrink-0 place-items-center rounded-md disabled:opacity-40 ${
        on ? "bg-selection text-content" : "text-content/55 hover:bg-content/10 hover:text-content"
      }`}
    >
      {children}
    </button>
  );
}
