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

function useAddressFocusOnEmptyTab(
  id: string,
  visible: boolean,
  url: string,
  opened: boolean,
  searchBox: React.RefObject<HTMLInputElement | null>,
  address: React.RefObject<HTMLInputElement | null>,
) {
  useEffect(() => {
    if (!visible || url || opened) return;
    const takeCursor = () =>
      requestAnimationFrame(() => {
        const input = searchBox.current ?? address.current;
        if (!input) return;
        input.focus();
        input.select();
        appLog("browser.address_focused", id);
      });
    let frame = takeCursor();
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
  }, [id, visible, url, opened, searchBox, address]);
}

function useBrowserTabSync(
  id: string,
  visible: boolean,
  opened: boolean,
  shown: boolean,
  capability: BrowserCapability | null,
  area: () => { x: number; y: number; width: number; height: number },
  box: React.RefObject<HTMLDivElement | null>,
  address: React.RefObject<HTMLInputElement | null>,
  setText: (next: string) => void,
  setPicker: (next: PickerState) => void,
  onMetaChange?: (patch: TerminalMetaPatch) => void,
) {
  const meta = useRef(onMetaChange);
  meta.current = onMetaChange;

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
  }, [id, opened, shown, capability, area, box]);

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

  useEffect(() => {
    const unlisten = listen<PickerState & { id: string }>(BROWSER_PICKER_EVENT, ({ payload }) => {
      if (payload.id === id) setPicker({ minimised: payload.minimised, picking: payload.picking });
    });
    return () => void unlisten.then((stop) => stop());
  }, [id, setPicker]);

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
  }, [id, address, setText]);
}

function useBrowserScreenshot(
  id: string,
  canCapture: boolean,
  box: React.RefObject<HTMLDivElement | null>,
  setError: (next: string | null) => void,
) {
  const [capturing, setCapturing] = useState(false);
  const capturePending = useRef(false);

  const screenshot = useCallback(() => {
    if (!canCapture || capturePending.current || box.current?.closest("[inert], [hidden]")) return;
    capturePending.current = true;
    setCapturing(true);
    setError(null);
    void captureBrowserScreenshot(id)
      .then((path) => requestAddToChat("", "plain", [path], { browserTabId: id }))
      .catch((reason) =>
        reportError(`browser:screenshot:${id}`, "Could not attach the Browser screenshot", {
          say: "The screenshot was not added to your message. Take it again.",
          details: String(reason),
        }),
      )
      .finally(() => {
        capturePending.current = false;
        setCapturing(false);
      });
  }, [canCapture, id, box, setError]);

  useEffect(() => {
    if (!canCapture) return;
    const stop = listen<string | null>(BROWSER_SCREENSHOT_SHORTCUT_EVENT, ({ payload }) => {
      if ((payload ?? shownBrowserTab()) === id) screenshot();
    });
    return () => {
      void stop.then((unlisten) => unlisten());
    };
  }, [canCapture, id, screenshot]);

  return { capturing, screenshot };
}

function useBoardTabEffects(id: string, url: string, visible: boolean, opened: boolean, insets: unknown, attempted: React.RefObject<string>, go: (target: string) => void) {
  useEffect(() => rememberBoardLink(url), [url]);
  useEffect(() => {
    if (!visible || !isBoardLink(url)) return;
    setBoardVisible(url, true);
    return () => setBoardVisible(url, false);
  }, [url, visible]);
  useEffect(() => {
    const resend = () => {
      if (opened && isBoardLink(attempted.current)) go(attempted.current);
    };
    window.addEventListener(SCHEME_CHANGE_EVENT, resend);
    return () => window.removeEventListener(SCHEME_CHANGE_EVENT, resend);
  }, [opened, attempted, go]);
  useEffect(() => {
    if (opened && visible && insets === null) {
      appLog("browser.page_hidden", `${id}: something the app draws covers the page's box`);
    }
  }, [id, opened, visible, insets]);
}

function useBrowserDeviceView(
  id: string,
  opened: boolean,
  setError: (msg: string | null) => void,
) {
  const [view, setView] = useState<DeviceView>(lastDeviceView);
  const chooseView = (next: DeviceView): Promise<void> => {
    const before = view;
    setView(next);
    rememberDeviceView(next);
    setError(null);
    if (!opened) return Promise.resolve();
    return browserTab.view(id, next).catch((reason) => {
      setView(before);
      setError(String(reason));
      throw reason;
    });
  };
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
  return { view, chooseView };
}

function useBrowserHostEnvironment() {
  const [capability, setCapability] = useState<BrowserCapability | null>(null);
  const [scale, setScale] = useState(1);
  useEffect(() => {
    void browserCapability().then(setCapability);
    void getCurrentWindow()
      .scaleFactor()
      .then(setScale, () => undefined);
  }, []);
  return { capability, scale };
}

function useBrowserNavigation(params: {
  id: string;
  url: string;
  capability: BrowserCapability | null;
  shown: boolean;
  view: DeviceView;
  scale: number;
  box: React.RefObject<HTMLDivElement | null>;
  liveInsets: { left: number; top: number; right: number; bottom: number } | null;
  setOpened: (v: boolean) => void;
  setError: (msg: string | null) => void;
}) {
  const { id, url, capability, shown, view, scale, box, liveInsets, setOpened, setError } = params;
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
  }, [box, scale, liveInsets]);

  const attempted = useRef("");
  const go = useCallback(
    (target: string) => {
      if (!target.trim()) return;
      setError(null);
      const where = area();
      attempted.current = target;
      appLog(
        "browser.open",
        `${id} ${view} shown=${shown} area=${Math.round(where.x)},${Math.round(where.y)} ${Math.round(where.width)}x${Math.round(where.height)} scale=${scale} ${linkPlace(target)}`,
      );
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
    [id, area, shown, view, scale, setOpened, setError],
  );

  const first = useRef(url);
  useEffect(() => {
    if (!first.current || !capability) return;
    const target = first.current;
    first.current = "";
    go(target);
  }, [capability, go]);

  return { area, attempted, go };
}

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
  const searchBox = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(url);
  const [opened, setOpened] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picker, setPicker] = useState<PickerState>({ minimised: false, picking: false });
  const { capability, scale } = useBrowserHostEnvironment();
  const { view, chooseView } = useBrowserDeviceView(id, opened, setError);
  const insets = usePageRoom(box, visible && opened);
  const frozen = useFrozenPicture(visible && opened && insets === null, () => browserTab.picture(id));
  const shown = visible && (insets !== null || frozen.pending);
  const lastInsets = useRef(insets);
  if (insets) lastInsets.current = insets;
  const liveInsets = lastInsets.current;
  useRegisteredNativeView(box, liveInsets, shown && opened);

  const { area, attempted, go } = useBrowserNavigation({
    id, url, capability, shown, view, scale, box, liveInsets, setOpened, setError,
  });
  useBoardTabEffects(id, url, visible, opened, insets, attempted, go);
  useAddressFocusOnEmptyTab(id, visible, url, opened, searchBox, address);
  useBrowserTabSync(id, visible, opened, shown, capability, area, box, address, setText, setPicker, onMetaChange);

  const canCapture = visible && opened && insets !== null && capability?.tabs === true;
  const { capturing, screenshot } = useBrowserScreenshot(id, canCapture, box, setError);

  return (
    <div className="flex h-full min-h-0 flex-col" data-browser-tab={id}>
      <BrowserToolbar
        addressRef={address}
        text={text}
        view={view}
        picker={picker}
        hasEmbeddedTabs={Boolean(capability?.tabs)}
        canCapture={canCapture}
        capturing={capturing}
        onTextChange={setText}
        onGo={go}
        onAction={(action) => void browserTab.go(id, action).catch((reason) => setError(String(reason)))}
        onChoose={(next) => void chooseView(next).catch(() => undefined)}
        onScreenshot={screenshot}
      />
      <BrowserViewport
        id={id}
        boxRef={box}
        searchBoxRef={searchBox}
        url={url}
        visible={visible}
        opened={opened}
        view={view}
        scale={scale}
        capability={capability}
        frozenPicture={frozen.picture}
        error={error}
        attempted={attempted.current}
        onOpenUrl={(target) => {
          setText(target);
          go(target);
        }}
        onError={setError}
      />
    </div>
  );
}

function BrowserToolbar({
  addressRef,
  text,
  view,
  picker,
  hasEmbeddedTabs,
  canCapture,
  capturing,
  onTextChange,
  onGo,
  onAction,
  onChoose,
  onScreenshot,
}: {
  addressRef: React.RefObject<HTMLInputElement | null>;
  text: string;
  view: DeviceView;
  picker: PickerState;
  hasEmbeddedTabs: boolean;
  canCapture: boolean;
  capturing: boolean;
  onTextChange: (next: string) => void;
  onGo: (target: string) => void;
  onAction: (action: BrowserAction) => void;
  onChoose: (next: DeviceView) => void;
  onScreenshot: () => void;
}) {
  const ipad = view === "ipad" || view === "ipad-landscape";
  const pickerButton = pickerAction(picker);
  return (
    <div className="flex h-9 shrink-0 items-center gap-1 border-b border-content/10 px-2 text-[12px]">
      <BarButton label="Back" onClick={() => onAction("back")}>
        <ArrowLeft className="size-3.5" />
      </BarButton>
      <BarButton label="Forward" onClick={() => onAction("forward")}>
        <ChevronRight className="size-3.5" />
      </BarButton>
      <BarButton label="Reload" onClick={() => onAction("reload")}>
        <RefreshCw className="size-3.5" />
      </BarButton>
      <input
        ref={addressRef}
        value={text}
        spellCheck={false}
        aria-label="Address"
        placeholder="Enter an address, e.g. localhost:5173"
        onChange={(event) => onTextChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") onGo(targetFor(text) ?? text);
        }}
        className="h-6 min-w-0 flex-1 rounded-md border border-content/10 bg-content/5 px-2 text-content outline-none focus:border-accent/60"
      />
      <div role="radiogroup" aria-label="Device view" className="flex items-center gap-0.5">
        <BarButton label="Phone (390×844)" on={view === "phone"} onClick={() => onChoose("phone")}>
          <Smartphone className="size-3.5" />
        </BarButton>
        <BarButton label="iPad (820×1180)" on={ipad} onClick={() => onChoose(ipad ? view : "ipad")}>
          <Tablet className={`size-3.5 ${view === "ipad-landscape" ? "rotate-90" : ""}`} />
        </BarButton>
        {ipad ? (
          <BarButton label="Turn the iPad" onClick={() => onChoose(turned(view))}>
            <RotateClockwise className="size-3.5" />
          </BarButton>
        ) : null}
        <BarButton label="Desktop (the tab's size)" on={view === "desktop"} onClick={() => onChoose("desktop")}>
          <Monitor className="size-3.5" />
        </BarButton>
      </div>
      {hasEmbeddedTabs ? (
        <BarButton
          label={capturing ? "Capturing page…" : `Attach page screenshot (${IS_MAC ? "Option" : "Alt"}+Shift+S)`}
          disabled={!canCapture || capturing}
          onClick={onScreenshot}
        >
          <Camera className="size-3.5" />
        </BarButton>
      ) : null}
      <BarButton label={pickerButton.label} on={picker.picking} onClick={() => onAction(pickerButton.action)}>
        <span className="relative grid place-items-center">
          <CursorMagicSelection className="size-3.5" />
          {picker.minimised ? (
            <span data-picker-minimised className="absolute -right-1 -top-1 size-1.5 rounded-full bg-accent" />
          ) : null}
        </span>
      </BarButton>
    </div>
  );
}

function BrowserViewport({
  id,
  boxRef,
  searchBoxRef,
  url,
  visible,
  opened,
  view,
  scale,
  capability,
  frozenPicture,
  error,
  attempted,
  onOpenUrl,
  onError,
}: {
  id: string;
  boxRef: React.RefObject<HTMLDivElement | null>;
  searchBoxRef: React.RefObject<HTMLInputElement | null>;
  url: string;
  visible: boolean;
  opened: boolean;
  view: DeviceView;
  scale: number;
  capability: BrowserCapability | null;
  frozenPicture: string | null;
  error: string | null;
  attempted: string;
  onOpenUrl: (target: string) => void;
  onError: (next: string | null) => void;
}) {
  return (
    <div ref={boxRef} data-native-browser-page={visible && opened && capability?.tabs ? "" : undefined} className="relative min-h-0 flex-1">
      {frozenPicture && visible ? <FrozenPage picture={frozenPicture} view={view} scale={scale} /> : null}
      {capability && !capability.tabs ? (
        <p className="p-6 text-[12px] text-content/55">{capability.note}</p>
      ) : !opened && !url ? (
        <IncordSearchHome
          ref={searchBoxRef}
          onOpen={onOpenUrl}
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
          {!opened && attempted ? (
            <button
              type="button"
              data-open-in-system
              className="text-content/70 underline hover:text-content"
              onClick={() => {
                appLog("link.system_from_tab", `${id} ${linkPlace(attempted)}`);
                void openInSystemBrowser(attempted).catch((reason) => onError(String(reason)));
              }}
            >
              Open in the system browser
            </button>
          ) : null}
        </div>
      ) : null}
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
