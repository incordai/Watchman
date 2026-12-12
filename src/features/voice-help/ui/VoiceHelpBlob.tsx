// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import { PageShownContext } from "../../../app/shell/KeptOpen";
import { Popover } from "../../../shared/ui/Popover";
import { X } from "../../../shared/ui/icons";
import { LAYER } from "../../../shared/lib/layers";
import type { SettingsSectionId } from "../../settings/model/settings";
import { isSettingsSectionId } from "../../settings/model/settings";
import { isVoiceModeOpen, subscribeVoiceMode } from "../../voice/model/notificationSpeech";
import {
  VOICE_HELP_SPEAKING_EVENT,
  asksAboutThisPage,
  bestMatch,
  kindOf,
  normalizePageId,
  rank,
  type Askable,
  type PublishedVoiceHelpIndex,
  type PublishedVoiceHelpPage,
  type VoiceHelpEntry,
} from "../model/voiceHelp";
import {
  VOICE_HELP_ENTRIES,
  VOICE_HELP_PAGES,
  VOICE_HELP_SHARED,
  formatVoiceHelpPageLabel,
  getVoiceHelpEntry,
  getVoiceHelpPageEntries,
  settingsSectionFromPageId,
} from "../model/voiceHelpCatalog";
import {
  VoiceHelpPlayer,
  loadVoiceHelpIndex,
  loadVoiceHelpPublishedPage,
} from "../model/voiceHelpAudio";
import "./voiceHelpBlob.css";

type PlayableEntry = VoiceHelpEntry & { file?: string };

type SpeakingState = {
  id: string;
  title: string;
  say: string;
  entry?: VoiceHelpEntry;
};

type Props = {
  /** Logical Watchman page key: "composer", "sessions", "chat", "settings/general", etc. */
  pageId: string;
  /**
   * "composer": compact orb embedded inline at the top-right corner of the chat
   * input box (after CacheMeter and ContextMeter), with its help window opening
   * on top of it (`side="top"`).
   * "floating": full-size orb anchored in the bottom-right corner of Settings
   * and main pages, with its help window opening on top of it.
   */
  variant?: "composer" | "floating";
  /** Optional navigation handler when inside Settings to jump to another section/setting. */
  onNavigateSetting?: (section: SettingsSectionId, settingId: string | null) => void;
  className?: string;
};

const AUTO_CLOSE_MS = 5000;

type TopicRowProps<T extends Askable> = {
  entry: T;
  active: boolean;
  label?: string;
  onPick: (entry: T) => void;
};

function TopicRow<T extends Askable>({
  entry,
  active,
  label,
  onPick,
}: TopicRowProps<T>) {
  return (
    <button
      type="button"
      aria-current={active ? "true" : undefined}
      onClick={() => onPick(entry)}
      className={`flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-[12px] leading-snug transition-colors hover:bg-content/8 hover:text-content ${
        active ? "bg-content/8 font-medium text-accent" : "text-content/85"
      }`}
    >
      <span className="min-w-0 flex-1 truncate">
        <span aria-hidden className={active ? "mr-1.5 text-accent" : "mr-1.5 text-content/40"}>
          ▶
        </span>
        {label ?? entry.title}
      </span>
    </button>
  );
}

/** Scrolls smoothly to the matching setting row or anchored section on screen. */
function scrollToAnchor(anchor: string): void {
  if (typeof document === "undefined") return;
  const escaped =
    typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(anchor) : anchor;
  const el =
    document.getElementById(`setting-${anchor}`) ??
    document.querySelector(`[data-setting-id="${escaped}"]`) ??
    document.querySelector(`[data-voice="${escaped}"]`);
  if (!el) return;
  const reduced =
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  el.scrollIntoView?.({ behavior: reduced ? "auto" : "smooth", block: "center" });
}

/** Active count of inline composer orbs so a page never renders both a composer orb and a floating orb. */
let activeComposerOrbs = 0;
const composerOrbListeners = new Set<() => void>();
function notifyComposerOrbListeners() {
  for (const listener of composerOrbListeners) listener();
}

export function VoiceHelpBlob({
  pageId,
  variant = "floating",
  onNavigateSetting,
  className = "",
}: Props) {
  const pageShown = useContext(PageShownContext);
  const [composerOrbActive, setComposerOrbActive] = useState(() => activeComposerOrbs > 0);
  useEffect(() => {
    if (variant === "composer") {
      // Only a visibly shown composer orb suppresses a page-level floating orb;
      // kept-mounted sessions/tabs hidden while viewing Settings, Memory, etc. must not.
      if (
        !pageShown ||
        orbRef.current?.closest("[hidden], .hidden, [inert], [aria-hidden='true']")
      ) {
        return;
      }
      activeComposerOrbs += 1;
      notifyComposerOrbListeners();
      return () => {
        activeComposerOrbs = Math.max(0, activeComposerOrbs - 1);
        notifyComposerOrbListeners();
      };
    }
    const sync = () => setComposerOrbActive(activeComposerOrbs > 0);
    composerOrbListeners.add(sync);
    sync();
    return () => {
      composerOrbListeners.delete(sync);
    };
  }, [pageShown, variant]);
  const normalizedPage = normalizePageId(pageId);
  const inputId = useId();
  const orbRef = useRef<HTMLDivElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const instanceIdRef = useRef(Math.random().toString(36).slice(2));

  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState<PublishedVoiceHelpIndex | null>(null);
  const [loadedPage, setLoadedPage] = useState<PublishedVoiceHelpPage | null>(null);
  const [speaking, setSpeaking] = useState<SpeakingState | null>(null);
  const [paused, setPaused] = useState(false);
  const [line, setLine] = useState("");
  const [question, setQuestion] = useState("");
  const [suggest, setSuggest] = useState<Askable[]>([]);
  const [menu, setMenu] = useState<{ title: string; items: PlayableEntry[] } | null>(null);
  const [listScope, setListScope] = useState<"page" | "all">("page");
  const [activityTick, setActivityTick] = useState(0);
  const bumpActivity = useCallback(() => setActivityTick((n) => n + 1), []);

  useEffect(() => {
    let active = true;
    void loadVoiceHelpIndex().then((next) => {
      if (active && next) setIndex(next);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const entry = index?.pages.find((p) => normalizePageId(p.path) === normalizedPage);
    if (!entry) return;
    let active = true;
    void loadVoiceHelpPublishedPage(entry.file).then((next) => {
      if (active && next) setLoadedPage(next);
    });
    return () => {
      active = false;
    };
  }, [index, normalizedPage]);

  const pageEntries = useMemo<PlayableEntry[]>(() => {
    if (loadedPage && normalizePageId(loadedPage.path) === normalizedPage) {
      return loadedPage.topics.map((t) => ({ ...t, kind: kindOf(t) }));
    }
    return getVoiceHelpPageEntries(normalizedPage);
  }, [loadedPage, normalizedPage]);
  const summary = useMemo(() => pageEntries.find((t) => t.page) ?? null, [pageEntries]);
  const parts = useMemo(() => pageEntries.filter((t) => !t.page), [pageEntries]);
  const groupedAllPages = useMemo(() => {
    const q = question.trim().toLowerCase();
    const askPool = index?.asks;
    if (askPool) {
      const byPath = new Map<string, Askable[]>();
      for (const item of askPool) {
        const key = normalizePageId(item.path);
        const list = byPath.get(key) ?? [];
        list.push(item);
        byPath.set(key, list);
      }
      return [...byPath.entries()]
        .map(([path, topics]) => {
          const label = formatVoiceHelpPageLabel(path);
          const items = topics.filter(
            (item) =>
              !q ||
              item.title.toLowerCase().includes(q) ||
              label.toLowerCase().includes(q) ||
              item.asks.some((a) => a.toLowerCase().includes(q)),
          );
          return { path, label, items };
        })
        .filter((group) => group.items.length > 0);
    }
    return VOICE_HELP_PAGES.map((page) => {
      const label = formatVoiceHelpPageLabel(page.path);
      const items = page.topics
        .map((topic) => getVoiceHelpEntry(topic.id))
        .filter((item): item is VoiceHelpEntry => item !== null)
        .filter(
          (item) =>
            !q ||
            item.title.toLowerCase().includes(q) ||
            label.toLowerCase().includes(q) ||
            item.asks.some((a) => a.toLowerCase().includes(q)),
        );
      return { path: page.path, label, items };
    }).filter((group) => group.items.length > 0);
  }, [index, question]);

  const playerRef = useRef<VoiceHelpPlayer | null>(null);
  if (!playerRef.current) {
    playerRef.current = new VoiceHelpPlayer({
      instanceId: instanceIdRef.current,
      onLine: (nextLine) => setLine(nextLine),
      onLevel: (level) => {
        orbRef.current?.style.setProperty("--vg-l", level.toFixed(3));
      },
      onEnded: () => {
        setSpeaking(null);
        setPaused(false);
        setLine("");
      },
    });
  }

  useEffect(() => {
    const player = playerRef.current;
    player?.attachAudioElement(audioRef.current);
    return () => {
      player?.dispose();
    };
  }, []);

  const stop = useCallback(() => {
    playerRef.current?.stop();
    setSpeaking(null);
    setPaused(false);
    setLine("");
    orbRef.current?.style.setProperty("--vg-l", "0");
  }, []);

  // Reset open suggestions/menu/scope when navigating to a different page, keeping playback controlled.
  useEffect(() => {
    setSuggest([]);
    setMenu(null);
    setListScope("page");
  }, [normalizedPage]);

  // Stop if another voice help blob starts speaking, if another unmuted media plays, or if hands-free opens.
  useEffect(() => {
    const myInstance = instanceIdRef.current;
    const onOtherHelp = (event: Event) => {
      const detail = (event as CustomEvent<{ instance?: string }>).detail;
      if (detail?.instance && detail.instance === myInstance) return;
      if (playerRef.current?.isPlaying()) stop();
    };
    const onMediaPlay = (event: Event) => {
      const target = event.target as HTMLMediaElement | null;
      if (target && target !== audioRef.current && !target.muted) stop();
    };
    window.addEventListener(VOICE_HELP_SPEAKING_EVENT, onOtherHelp);
    document.addEventListener("play", onMediaPlay, true);
    const unsubVoice = subscribeVoiceMode(() => {
      if (isVoiceModeOpen()) stop();
    });
    return () => {
      window.removeEventListener(VOICE_HELP_SPEAKING_EVENT, onOtherHelp);
      document.removeEventListener("play", onMediaPlay, true);
      unsubVoice();
    };
  }, [stop]);

  // Cursor-tracking eyes: writes CSS variables straight to the orb with zero React re-renders.
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const maxTravel = variant === "composer" ? 1.3 : 2.4;
    const reset = () => {
      orbRef.current?.style.setProperty("--vg-ex", "0px");
      orbRef.current?.style.setProperty("--vg-ey", "0px");
    };
    const onMove = (e: PointerEvent) => {
      const el = orbRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return;
      const dx = e.clientX - (r.left + r.width / 2);
      const dy = e.clientY - (r.top + r.height / 2);
      const dist = Math.hypot(dx, dy);
      const angle = Math.atan2(dy, dx);
      const travel = maxTravel * Math.min(1, dist / 140);
      el.style.setProperty("--vg-ex", `${(Math.cos(angle) * travel).toFixed(2)}px`);
      el.style.setProperty("--vg-ey", `${(Math.sin(angle) * travel).toFixed(2)}px`);
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("blur", reset);
    document.addEventListener("mouseleave", reset);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("blur", reset);
      document.removeEventListener("mouseleave", reset);
    };
  }, [variant]);

  const topicFor = useCallback(
    async (id: string, onPath: string): Promise<PlayableEntry | null> => {
      const targetPath = normalizePageId(onPath);
      const pageMeta = index?.pages.find((p) => normalizePageId(p.path) === targetPath);
      if (pageMeta) {
        const published = await loadVoiceHelpPublishedPage(pageMeta.file);
        const found = published?.topics.find((t) => t.id === id);
        if (found) return { ...found, kind: kindOf(found) };
      }
      return getVoiceHelpEntry(id);
    },
    [index],
  );

  const speakEntry = useCallback(
    (entry: PlayableEntry) => {
      setSuggest([]);
      if (entry.choices?.length) {
        const items = entry.choices
          .map((id) => pageEntries.find((p) => p.id === id) ?? getVoiceHelpEntry(id))
          .filter((item): item is PlayableEntry => item !== null);
        setMenu({ title: entry.title, items });
      } else {
        setMenu((current) =>
          current?.items.some((item) => item.id === entry.id) ? current : null,
        );
      }

      setPaused(false);
      setSpeaking({ id: entry.id, title: entry.title, say: entry.say, entry });
      void playerRef.current?.play(entry.id, entry.say, true, entry.file);

      if (entry.anchor && entry.path === normalizedPage) {
        scrollToAnchor(entry.anchor);
      }
    },
    [normalizedPage, pageEntries],
  );

  const pickAskable = useCallback(
    async (item: Askable) => {
      const resolved = await topicFor(item.id, item.path);
      if (resolved) speakEntry(resolved);
    },
    [speakEntry, topicFor],
  );

  const ask = useCallback(
    async (rawQuery: string) => {
      const q = rawQuery.trim();
      if (!q) return;
      if (summary && asksAboutThisPage(q)) {
        speakEntry(summary);
        return;
      }
      const askPool: readonly Askable[] = index?.asks ?? VOICE_HELP_ENTRIES;
      const hit = bestMatch(q, askPool, normalizedPage);
      if (hit) {
        const resolved = await topicFor(hit.topic.id, hit.topic.path);
        if (resolved) {
          speakEntry(resolved);
          return;
        }
      }
      const near = rank(q, askPool, normalizedPage)
        .filter((m) => m.score >= 0.15)
        .slice(0, 4)
        .map((m) => m.topic);
      const here = pageEntries.slice(0, 4);
      setSuggest(near.length ? near : here.length ? here : askPool.slice(0, 4));
      const noMatchClip = index?.shared?.noMatch;
      const noMatchSay = noMatchClip?.say ?? VOICE_HELP_SHARED.noMatch;
      setPaused(false);
      setSpeaking({
        id: "shared-noMatch",
        title: "Closest topics",
        say: noMatchSay,
      });
      void playerRef.current?.play("shared-noMatch", noMatchSay, true, noMatchClip?.file);
    },
    [index, normalizedPage, pageEntries, speakEntry, summary, topicFor],
  );

  const pause = useCallback(() => {
    if (!speaking || paused) return;
    playerRef.current?.pause();
    setPaused(true);
  }, [paused, speaking]);

  const resume = useCallback(() => {
    if (!speaking || !paused) return;
    setPaused(false);
    playerRef.current?.resume();
  }, [paused, speaking]);

  const toggleOpen = useCallback(() => {
    setOpen((prev) => {
      const next = !prev;
      if (next) {
        bumpActivity();
        window.requestAnimationFrame(() => inputRef.current?.focus());
      } else {
        setSuggest([]);
      }
      return next;
    });
  }, [bumpActivity]);

  const isPlaying = Boolean(speaking && !paused);

  // Auto-close the help window when left open idle for more than 5 seconds.
  useEffect(() => {
    if (!open || isPlaying) return;
    const timer = window.setTimeout(() => {
      setOpen(false);
      setMenu(null);
      setSuggest([]);
    }, AUTO_CLOSE_MS);
    return () => window.clearTimeout(timer);
  }, [open, isPlaying, activityTick, listScope, menu, question, speaking]);

  const toggleMouth = useCallback(() => {
    if (speaking) {
      if (paused) resume();
      else pause();
      return;
    }
    if (summary) {
      setOpen(true);
      speakEntry(summary);
      return;
    }
    toggleOpen();
  }, [paused, pause, resume, speakEntry, speaking, summary, toggleOpen]);

  const showPopover = Boolean(open || speaking || menu);

  // If a matched topic belongs to a different Settings page, offer a jump link.
  const awaySettingSection = useMemo(() => {
    const entry = speaking?.entry;
    if (!entry || entry.path === normalizedPage) return null;
    const targetSection = settingsSectionFromPageId(entry.path);
    if (!targetSection || !isSettingsSectionId(targetSection)) return null;
    return { section: targetSection, anchor: entry.anchor ?? null };
  }, [normalizedPage, speaking?.entry]);

  const mouthLabel = isPlaying
    ? "Pause voice help"
    : speaking && paused
      ? "Resume voice help"
      : "Play voice help for this page";

  const iconSize = variant === "composer" ? "size-1.5" : "size-2.5";

  const orbMarkup = (
    <div
      ref={orbRef}
      data-voice-help-blob={variant}
      data-voice-help-page={normalizedPage}
      className={`vh-orb pointer-events-auto shrink-0 ${
        variant === "composer" ? "vh-orb-composer" : ""
      } ${isPlaying ? "vh-speaking" : ""} ${className}`}
    >
      <audio
        ref={audioRef}
        preload="none"
        hidden
        onTimeUpdate={(e) => {
          const a = e.currentTarget;
          playerRef.current?.onAudioTimeUpdate(a.currentTime, a.duration);
        }}
        onEnded={() => playerRef.current?.onAudioEnded()}
      />
      <button
        type="button"
        onClick={toggleOpen}
        aria-label={open ? "Close voice help" : "Open voice help"}
        aria-expanded={showPopover}
        title="Voice help"
        className="vh-blob focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      />
      <div className="vh-face">
        <div className="vh-eyes" aria-hidden>
          <span className="vh-eye">
            <span className="vh-pupil" />
          </span>
          <span className="vh-eye">
            <span className="vh-pupil" />
          </span>
        </div>
        <button
          type="button"
          onClick={toggleMouth}
          aria-label={mouthLabel}
          aria-pressed={isPlaying}
          title={mouthLabel}
          className="vh-mouth focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
        >
          {isPlaying ? (
            <svg viewBox="0 0 12 12" className={`${iconSize} fill-current`} aria-hidden>
              <rect x="2.2" y="2" width="2.6" height="8" rx="0.8" />
              <rect x="7.2" y="2" width="2.6" height="8" rx="0.8" />
            </svg>
          ) : (
            <svg
              viewBox="0 0 12 12"
              className={`${iconSize} translate-x-[0.5px] fill-current`}
              aria-hidden
            >
              <path d="M3 2.1v7.8c0 .5.55.8.98.54l6.2-3.9a.63.63 0 0 0 0-1.08l-6.2-3.9A.63.63 0 0 0 3 2.1z" />
            </svg>
          )}
        </button>
      </div>

      {showPopover ? (
        <Popover
          anchor={orbRef}
          side="top"
          align="end"
          gap={10}
          width={376}
          maxHeight={480}
          layer={LAYER.popover}
          bare
          avoidNative
          onDismiss={(reason) => {
            if (reason === "escape" && speaking) {
              stop();
              return;
            }
            if (reason === "escape" && menu) {
              setMenu(null);
              return;
            }
            setOpen(false);
            setMenu(null);
            setSuggest([]);
            if (paused) stop();
          }}
          onPointerDown={bumpActivity}
          onKeyDown={bumpActivity}
          onInput={bumpActivity}
          onScrollCapture={bumpActivity}
          data-voice-help-window
          className="vh-bubble overflow-y-auto overscroll-contain text-[13px] text-content"
        >
          <div className="flex items-center justify-between gap-2 pb-1">
            <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-accent">
              Watchman Voice Help
            </span>
            <div className="flex items-center gap-2">
              {open ? (
                <div
                  role="tablist"
                  aria-label="Topic list scope"
                  className="flex items-center rounded-md border border-content/12 bg-content/5 p-0.5 text-[10.5px]"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={listScope === "page"}
                    title="Topics for this page"
                    onClick={() => {
                      setMenu(null);
                      setListScope("page");
                    }}
                    className={`rounded px-2 py-0.5 transition-colors ${
                      listScope === "page"
                        ? "bg-accent/20 font-medium text-accent"
                        : "text-content/60 hover:text-content"
                    }`}
                  >
                    This
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={listScope === "all"}
                    title="All Watchman help topics"
                    onClick={() => {
                      setMenu(null);
                      setListScope("all");
                    }}
                    className={`rounded px-2 py-0.5 transition-colors ${
                      listScope === "all"
                        ? "bg-accent/20 font-medium text-accent"
                        : "text-content/60 hover:text-content"
                    }`}
                  >
                    All
                  </button>
                </div>
              ) : null}
              <button
                type="button"
                onClick={() => {
                  stop();
                  setOpen(false);
                  setMenu(null);
                  setSuggest([]);
                }}
                aria-label="Close voice help panel"
                title="Close"
                className="grid size-6 shrink-0 place-items-center rounded text-content/50 transition-colors hover:bg-content/8 hover:text-content"
              >
                <X className="size-3.5" />
              </button>
            </div>
          </div>

          <div aria-live="polite" className="relative">
            {speaking ? (
              <div className="mt-1">
                <p className="m-0 text-[12px] font-medium text-accent">{speaking.title}</p>
                <p className="m-0 mt-1 text-[12.5px] leading-snug text-content/90">{line}</p>
                <div className="mt-2 flex flex-wrap items-center gap-3 text-[11.5px] text-content/55">
                  <button
                    type="button"
                    onClick={paused ? resume : pause}
                    className="font-medium hover:text-content"
                  >
                    {paused ? "Resume" : "Pause"}
                  </button>
                  <button type="button" onClick={stop} className="hover:text-content">
                    Stop
                  </button>
                  {awaySettingSection && onNavigateSetting ? (
                    <button
                      type="button"
                      onClick={() =>
                        onNavigateSetting(awaySettingSection.section, awaySettingSection.anchor)
                      }
                      className="text-accent hover:underline"
                    >
                      Go to that setting
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>

          {menu ? (
            <div className={speaking ? "mt-3 border-t border-content/10 pt-2.5" : "mt-1"}>
              <div className="flex items-baseline justify-between gap-3 text-[10.5px] font-medium uppercase tracking-[0.12em] text-content/50">
                <span>{menu.title}</span>
                <button
                  type="button"
                  onClick={() => setMenu(null)}
                  className="normal-case tracking-normal hover:text-content"
                >
                  Back
                </button>
              </div>
              <ul className="m-0 mt-1.5 max-h-44 list-none space-y-1 overflow-y-auto p-0 pr-1 text-[12px]">
                {menu.items.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      aria-current={speaking?.id === item.id ? "true" : undefined}
                      onClick={() => speakEntry(item)}
                      className={`w-full rounded-md px-1.5 py-1 text-left leading-snug hover:bg-content/8 hover:text-content ${
                        speaking?.id === item.id ? "text-accent" : "text-content/80"
                      }`}
                    >
                      {speaking?.id === item.id ? "▶ " : ""}
                      {item.title}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {open && !menu && listScope === "page" && (summary || parts.length > 0) ? (
            <div className={speaking ? "mt-3 border-t border-content/10 pt-2.5" : "mt-1.5"}>
              <div
                data-voice-help-list="page"
                className="max-h-60 space-y-0.5 overflow-y-auto pr-1"
              >
                {summary ? (
                  <TopicRow
                    entry={summary}
                    active={speaking?.id === summary.id}
                    label="Explain this page"
                    onPick={speakEntry}
                  />
                ) : null}
                {parts.map((topic) => (
                  <TopicRow
                    key={topic.id}
                    entry={topic}
                    active={speaking?.id === topic.id}
                    onPick={speakEntry}
                  />
                ))}
              </div>
              {parts.length === 0 ? (
                <button
                  type="button"
                  onClick={() => setListScope("all")}
                  className="mt-1.5 text-[11.5px] text-content/60 hover:text-accent"
                >
                  Browse all Watchman topics →
                </button>
              ) : null}
            </div>
          ) : null}

          {open && !menu && listScope === "all" ? (
            <div className={speaking ? "mt-3 border-t border-content/10 pt-2.5" : "mt-1.5"}>
              <div
                data-voice-help-list="all"
                className="max-h-64 space-y-2.5 overflow-y-auto pr-1"
              >
                {groupedAllPages.length > 0 ? (
                  groupedAllPages.map((group) => (
                    <div key={group.path}>
                      <div className="px-2 pb-0.5 text-[10px] font-semibold uppercase tracking-[0.1em] text-content/45">
                        {group.label}
                      </div>
                      <div className="space-y-0.5">
                        {group.items.map((topic) => (
                          <TopicRow
                            key={topic.id}
                            entry={topic}
                            active={speaking?.id === topic.id}
                            onPick={(item) => void pickAskable(item)}
                          />
                        ))}
                      </div>
                    </div>
                  ))
                ) : (
                  <p className="px-2 py-1 text-[12px] text-content/55">
                    No matching topics. Press Ask for closest matches.
                  </p>
                )}
              </div>
            </div>
          ) : null}

          {open ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void ask(question);
              }}
              className="mt-3 flex items-center gap-2 border-t border-content/10 pt-2.5"
            >
              <label htmlFor={inputId} className="sr-only">
                Ask Watchman voice help
              </label>
              <input
                id={inputId}
                ref={inputRef}
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder="Ask what any control or setting does…"
                autoComplete="off"
                maxLength={200}
                className="min-w-0 flex-1 border-0 border-b border-content/15 bg-transparent px-0 py-1 text-[12.5px] text-content placeholder:text-content/40 focus:border-accent focus:outline-none"
              />
              <button
                type="submit"
                className="shrink-0 text-[12px] font-medium text-accent hover:text-content"
              >
                Ask
              </button>
            </form>
          ) : null}

          {open && suggest.length > 0 ? (
            <ul className="m-0 mt-2 list-none space-y-1 p-0 text-[11.5px]">
              {suggest.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => void pickAskable(item)}
                    className="text-left text-content/60 hover:text-content"
                  >
                    → {item.title}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </Popover>
      ) : null}
    </div>
  );

  if (variant === "composer") {
    return orbMarkup;
  }
  if (!pageShown || composerOrbActive) {
    return null;
  }

  return (
    <div className="pointer-events-none fixed right-2.5 bottom-3 z-40 flex items-end justify-end">
      {orbMarkup}
    </div>
  );
}
