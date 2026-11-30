// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { SerializeAddon } from "@xterm/addon-serialize";
import { Terminal } from "@xterm/xterm";
import { useEffect, useRef } from "react";
import {
  getPtyStatus,
  killPty,
  resizePty,
  spawnPty,
  subscribePty,
  writePty,
} from "../../../platform/tauri/pty";
import { isOscColorQuery, oscColorReply } from "../model/terminalChrome";
import {
  openTerminalLink,
  terminalLinks,
  type TerminalCell,
} from "../model/terminalLinks";
import {
  isMacTerminalClearShortcut,
  macTerminalShortcutData,
} from "../model/terminalKeys";
import {
  defaultTerminalTitle,
  scanOscCwd,
  type TerminalMetaPatch,
} from "../model/terminalTab";
import {
  loadTerminalHistory,
  restoredHistory,
  serializeHistory,
  trackTerminalHistory,
} from "../model/terminalHistory";
import { isLightScheme, SCHEME_CHANGE_EVENT } from "../../settings/model/appearance";
import { fontSizeMultiplier, watchFontSize } from "../../settings/model/fontScale";
import {
  applyTerminalChrome,
  fitTerminal,
  resetGridStretch,
  type TerminalFitMode,
} from "../model/terminalLayout";
import { IS_MAC } from "../../../platform/tauri/platform";
import type { TerminalAgentChoice } from "../../workspace/model/layout";
import "@xterm/xterm/css/xterm.css";

type Props = {
  id: string;
  cwd: string;
  active: boolean;
  /** A terminal agent tab: that CLI runs in place of the shell. */
  agent?: TerminalAgentChoice;
  onMetaChange?: (patch: TerminalMetaPatch) => void;
};

function cssColor(expr: string, fallback: string): string {
  const probe = document.createElement("span");
  probe.style.color = expr;
  document.body.appendChild(probe);
  const color = getComputedStyle(probe).color;
  probe.remove();
  return color || fallback;
}

function cssHexColor(expr: string, fallback: string): string {
  const color = cssColor(expr, fallback);
  if (/^#[\da-f]{6}$/i.test(color)) return color;
  const channels = color.match(/[\d.]+/g)?.slice(0, 3).map(Number);
  if (!channels || channels.length < 3 || channels.some(Number.isNaN)) {
    return fallback;
  }
  return `#${channels
    .map((channel) =>
      Math.round(Math.min(255, Math.max(0, channel)))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

const ANSI_DARK = {
  black: "#1d2428",
  red: "#f87171",
  green: "#4ade80",
  yellow: "#fbbf24",
  blue: "#60a5fa",
  magenta: "#c084fc",
  cyan: "#22d3ee",
  white: "#e8eef2",
  brightBlack: "#64748b",
  brightRed: "#fca5a5",
  brightGreen: "#86efac",
  brightYellow: "#fde68a",
  brightBlue: "#93c5fd",
  brightMagenta: "#d8b4fe",
  brightCyan: "#67e8f9",
  brightWhite: "#f8fafc",
};

// One-Light-family palette tuned for a near-white canvas.
const ANSI_LIGHT = {
  black: "#383a42",
  red: "#e45649",
  green: "#50a14f",
  yellow: "#c18401",
  blue: "#4078f2",
  magenta: "#a626a4",
  cyan: "#0184bc",
  white: "#fafafa",
  brightBlack: "#7c8591",
  brightRed: "#df6b60",
  brightGreen: "#68b567",
  brightYellow: "#d19a2f",
  brightBlue: "#5c89f5",
  brightMagenta: "#b54bb3",
  brightCyan: "#1f9cc9",
  brightWhite: "#ffffff",
};

function terminalTheme(light: boolean) {
  return {
    background: "#00000000",
    foreground: cssColor("var(--color-content)", light ? "#2e2e2e" : "#e8eef2"),
    cursor: cssColor("var(--color-accent)", light ? "#4078f2" : "#4da3f5"),
    cursorAccent: light ? "#ffffff" : "#000000",
    selectionBackground: light ? "rgba(0,0,0,0.18)" : "rgba(255,255,255,0.18)",
    selectionInactiveBackground: light
      ? "rgba(0,0,0,0.08)"
      : "rgba(255,255,255,0.08)",
    ...(light ? ANSI_LIGHT : ANSI_DARK),
  };
}

function monoFont(): string {
  const fromCss = getComputedStyle(document.documentElement)
    .getPropertyValue("--font-mono")
    .trim();
  return fromCss || "ui-monospace, SFMono-Regular, Menlo, Monaco, monospace";
}

function oscColors() {
  const light = isLightScheme();
  return {
    fg: cssHexColor(
      "var(--color-content)",
      light ? "#2e2e2e" : "#ebebeb",
    ),
    bg: cssHexColor(
      "var(--color-background-base)",
      light ? "#f7f7f7" : "#171717",
    ),
    cursor: cssHexColor(
      "var(--color-accent)",
      light ? "#4078f2" : "#4da3f5",
    ),
  };
}

/**
 * A view's teardown of its shell, by terminal id. A view that mounts with the
 * same id (StrictMode's remount, a pane moved between the dock and a file
 * pane) waits for it: a kill that lands after the new view subscribed would
 * drop its output listener and end the shell it just started.
 */
const stoppingPtys = new Map<string, Promise<void>>();

export function TerminalView({ id, cwd, active, agent, onMetaChange }: Props) {
  const outerRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const spawned = useRef(false);
  const applySizeRef = useRef<() => void>(() => {});
  const onMetaChangeRef = useRef(onMetaChange);
  onMetaChangeRef.current = onMetaChange;
  const runningProcessRef = useRef<string | null>(null);
  // A tab keeps the agent it was made with: read once per spawn, like its id.
  const agentRef = useRef(agent);
  agentRef.current = agent;
  const agentId = agent?.id;

  useEffect(() => {
    const tabAgent = agentRef.current;
    const outer = outerRef.current;
    const host = hostRef.current;
    if (!outer || !host) return;

    const term = new Terminal({
      cursorBlink: true,
      cursorStyle: "bar",
      fontFamily: monoFont(),
      // xterm measures its own text using a numeric size, outside app CSS.
      fontSize: 13 * fontSizeMultiplier(),
      lineHeight: 1,
      letterSpacing: 0,
      // About 12 bytes per cell, retained for every open terminal. Still
      // twice the rows a restored terminal gets back (terminalHistory.ts).
      scrollback: 2000,
      allowTransparency: true,
      smoothScrollDuration: 0,
      theme: terminalTheme(isLightScheme()),
      macOptionIsMeta: IS_MAC,
      // OSC 8 hyperlinks: opened on click, http(s) only (terminalLinks.ts).
      linkHandler: { activate: (_event, uri) => openTerminalLink(uri) },
    });
    const serializer = new SerializeAddon();
    term.loadAddon(serializer);
    // Plain http(s) addresses a program prints.
    const linkProvider = term.registerLinkProvider({
      provideLinks(row, callback) {
        const line = term.buffer.active.getLine(row - 1);
        if (!line) return callback(undefined);
        const cells: TerminalCell[] = [];
        for (let x = 0; x < line.length; x += 1) {
          const cell = line.getCell(x);
          cells.push({ chars: cell?.getChars() ?? "", width: cell?.getWidth() ?? 1 });
        }
        const links = terminalLinks(cells);
        callback(
          links.length
            ? links.map((link) => ({
                range: {
                  start: { x: link.startColumn, y: row },
                  end: { x: link.endColumn, y: row },
                },
                text: link.url,
                activate: (_event, uri) => openTerminalLink(uri),
              }))
            : undefined,
        );
      },
    });
    term.open(host);
    termRef.current = term;
    let closed = false;
    // The normal screen only: a full-screen program's frame is its own, and
    // its modes (mouse, bracketed paste) belong to a process that is gone.
    const history = trackTerminalHistory(id, () =>
      serializeHistory((rows) =>
        serializer.serialize({
          scrollback: rows,
          excludeAltBuffer: true,
          excludeModes: true,
        }),
      ),
    );

    const onCopy = (event: ClipboardEvent) => {
      const text = term.getSelection();
      if (!text) return;
      event.clipboardData?.setData("text/plain", text);
      event.preventDefault();
    };
    const onPaste = (event: ClipboardEvent) => {
      const text = event.clipboardData?.getData("text/plain");
      if (!text) return;
      event.preventDefault();
      term.paste(text);
    };
    host.addEventListener("copy", onCopy);
    host.addEventListener("paste", onPaste);

    term.attachCustomKeyEventHandler((event) => {
      const shortcutData = IS_MAC ? macTerminalShortcutData(event) : null;
      if (shortcutData) {
        if (event.type === "keydown") {
          event.preventDefault();
          event.stopPropagation();
          term.input(shortcutData);
        }
        return false;
      }
      if (IS_MAC && isMacTerminalClearShortcut(event)) {
        if (event.isComposing) return false;
        if (event.type === "keydown") {
          event.preventDefault();
          term.clear();
        }
        return false;
      }

      const mod = event.metaKey || event.ctrlKey;
      if (!mod || event.altKey) return true;
      const key = event.key.toLowerCase();
      if (key === "c") {
        if (term.hasSelection()) return false;
        if (event.metaKey && !event.ctrlKey) return false;
        return true;
      }
      if (key === "v") return false;
      return true;
    });

    let oscBuffer = "";

    // Subscribed only once the previous view of this id has finished its
    // teardown (see `stoppingPtys`), so its kill cannot drop this listener.
    let unsubscribe = () => {};
    const subscribe = () =>
      subscribePty(
        id,
        (data) => {
          const onMeta = onMetaChangeRef.current;
          if (onMeta) {
            const text = new TextDecoder().decode(data);
            const scanned = scanOscCwd(text, oscBuffer);
            oscBuffer = scanned.rest;
            if (scanned.cwd) {
              const patch: TerminalMetaPatch = { cwd: scanned.cwd };
              // An agent tab keeps the agent's name, wherever it cds.
              if (!runningProcessRef.current && !tabAgent) {
                patch.title = defaultTerminalTitle(scanned.cwd);
              }
              onMeta(patch);
            }
          }
          term.write(data);
          history.touched();
        },
        (code) => {
          if (closed) return;
          const status = code == null ? "" : ` (${code})`;
          term.writeln(`\r\n[process exited${status}]`);
          if (tabAgent) onMetaChangeRef.current?.({ foreground: null });
        },
      );

    // What this tab showed before a restart goes in first, so the new shell's
    // prompt lands under it. A history that can't be read is only a loss of
    // old output: the shell still starts.
    let spawnSent = false;
    let spawnDone = false;
    const starting = (stoppingPtys.get(id) ?? Promise.resolve())
      .then(() => {
        if (closed) throw new Error("Terminal closed before it started");
        unsubscribe = subscribe();
        return loadTerminalHistory(id)
          .then((saved) => {
            const restored = closed ? null : restoredHistory(saved);
            if (restored) term.write(restored);
          })
          .catch(() => undefined);
      })
      .then(() => {
        if (closed) throw new Error("Terminal closed before it started");
        spawnSent = true;
        return spawnPty(
          id,
          cwd,
          term.cols,
          term.rows,
          tabAgent?.id,
          tabAgent?.accountId,
        );
      })
      .then(() => {
        spawnDone = true;
        if (closed) return;
        spawned.current = true;
        // The agent is the tab's running process, on every platform: Windows
        // has no foreground-process lookup to find it.
        if (tabAgent) {
          onMetaChangeRef.current?.({ title: tabAgent.label, foreground: tabAgent.label });
        }
      })
      .catch((error) => {
        spawned.current = false;
        if (!closed) {
          const message =
            error instanceof Error ? error.message : String(error);
          term.writeln(`\x1b[31m${message}\x1b[0m`);
        }
        throw error;
      });
    void starting.catch(() => undefined);

    const dataSub = term.onData((data) => {
      void starting
        .then(() => (closed ? undefined : writePty(id, data)))
        .catch(() => undefined);
    });

    const replyOsc = (code: 10 | 11 | 12, hex: string) => {
      const reply = oscColorReply(code, hex);
      if (reply) {
        void starting
          .then(() => (closed ? undefined : writePty(id, reply)))
          .catch(() => undefined);
      }
      return true;
    };
    const oscFg = term.parser.registerOscHandler(10, (data) =>
      isOscColorQuery(data) ? replyOsc(10, oscColors().fg) : false,
    );
    const oscBg = term.parser.registerOscHandler(11, (data) =>
      isOscColorQuery(data) ? replyOsc(11, oscColors().bg) : false,
    );
    const oscCursor = term.parser.registerOscHandler(12, (data) =>
      isOscColorQuery(data) ? replyOsc(12, oscColors().cursor) : false,
    );

    const onSchemeChange = () => {
      term.options.theme = terminalTheme(isLightScheme());
    };
    window.addEventListener(SCHEME_CHANGE_EVENT, onSchemeChange);

    term.attachCustomWheelEventHandler(() => {
      if (term.element?.classList.contains("enable-mouse-events")) return true;
      return term.buffer.active.type !== "alternate";
    });

    let lastCols = 0;
    let lastRows = 0;
    let raf = 0;
    let tuiMode = false;

    const fitMode = (): TerminalFitMode =>
      term.buffer.active.type === "alternate" ? "tui" : "shell";

    const syncAltScreenMode = () => {
      const next = fitMode() === "tui";
      if (next === tuiMode) return;
      tuiMode = next;
      applyTerminalChrome(term, outer, next);
      if (!next) resetGridStretch(term);
      lastCols = 0;
      lastRows = 0;
      schedule();
    };

    const applySize = () => {
      if (closed) return;
      const next = fitTerminal(term, host, fitMode());
      if (!next) return;
      const { cols, rows } = next;
      if (cols === lastCols && rows === lastRows) return;
      lastCols = cols;
      lastRows = rows;
      void starting
        .then(() => (closed ? undefined : resizePty(id, cols, rows)))
        .catch(() => {
          lastCols = 0;
          lastRows = 0;
        });
    };

    const schedule = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        applySize();
      });
    };

    applySizeRef.current = applySize;
    const renderSub = term.onRender(() => {
      if (!spawned.current) applySize();
    });
    const bufferSub = term.buffer.onBufferChange(syncAltScreenMode);
    syncAltScreenMode();
    const frame = requestAnimationFrame(applySize);
    const observer = new ResizeObserver(schedule);
    observer.observe(host);
    // Refit the grid and PTY when the changed font shifts cell dimensions.
    const unwatchFont = watchFontSize((adjustment) => {
      term.options.fontSize = 13 * fontSizeMultiplier(adjustment);
      schedule();
    });

    return () => {
      closed = true;
      cancelAnimationFrame(frame);
      if (raf) cancelAnimationFrame(raf);
      observer.disconnect();
      unwatchFont();
      outer.classList.remove("watchman-terminal--alt-screen");
      applySizeRef.current = () => {};
      host.removeEventListener("copy", onCopy);
      host.removeEventListener("paste", onPaste);
      window.removeEventListener(SCHEME_CHANGE_EVENT, onSchemeChange);
      dataSub.dispose();
      oscFg.dispose();
      oscBg.dispose();
      oscCursor.dispose();
      renderSub.dispose();
      bufferSub.dispose();
      unsubscribe();
      history.close();
      // A mount closed before its shell started owns no shell: its kill would
      // land on the one the next mount of this id starts. A started shell is
      // killed now, before a remount (a pane moved to another tab) subscribes
      // to this id and starts its own — and that remount waits for this.
      const teardown: Promise<void> = spawnDone
        ? killPty(id)
        : starting
            .catch(() => undefined)
            .then(() => (spawnSent ? killPty(id) : undefined));
      const stopping = teardown.finally(() => {
        if (stoppingPtys.get(id) === stopping) stoppingPtys.delete(id);
      });
      stoppingPtys.set(id, stopping);
      linkProvider.dispose();
      term.dispose();
      termRef.current = null;
      spawned.current = false;
    };
  }, [id]);

  // Identity-stable: the callers pass an inline arrow, so depending on the
  // prop itself would tear down and re-arm the poll — and re-fork `ps` — on
  // every parent render.
  const wantsMeta = !!onMetaChange;

  useEffect(() => {
    // An agent tab's running process is the agent, set when it starts.
    if (!wantsMeta || agentId) return;
    let lastForeground: string | null = null;
    let inFlight = false;
    const refresh = () => {
      if (!spawned.current) return;
      // Each status read forks `ps`; an off-screen window has no title to paint.
      if (document.hidden) return;
      if (inFlight) return;
      inFlight = true;
      void getPtyStatus(id)
        .then(({ foreground }) => {
          const fg = foreground?.trim() || null;
          runningProcessRef.current = fg;
          if (fg === lastForeground) return;
          lastForeground = fg;
          onMetaChangeRef.current?.(
            fg
              ? { title: fg, foreground: fg }
              : { title: defaultTerminalTitle(cwd), foreground: null },
          );
        })
        .catch(() => undefined)
        .finally(() => {
          inFlight = false;
        });
    };
    refresh();
    const interval = setInterval(refresh, 1000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [id, cwd, wantsMeta, agentId]);

  useEffect(() => {
    if (!active) return;
    applySizeRef.current();
    termRef.current?.focus();
  }, [active]);

  return (
    <div
      ref={outerRef}
      className="watchman-terminal flex h-full w-full min-h-0 min-w-0 flex-col"
      onMouseDown={() => termRef.current?.focus()}
    >
      <div
        ref={hostRef}
        className="watchman-terminal-host min-h-0 min-w-0 flex-1 overflow-hidden"
      />
    </div>
  );
}
