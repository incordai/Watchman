import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { ChevronDown, LoaderCircle, Mic } from "../../../shared/ui/icons";
import { Popover } from "../../../shared/ui/Popover";
import { Switch } from "../../memory/ui/Switch";
import { Dictation, spokenSend, type DictationState } from "../model/dictation";
import { languageCode } from "../model/voiceEngine";
import { stopSpeaking, subscribeSpeaking, unlockSpeech } from "../model/speech";
import { prepareAcknowledgements, setVoiceModeOpen } from "../model/readAloud";
import { VoiceMode, keepFocus } from "./VoiceMode";

/** How long after a spoken reply ends before hands-free listens again. */
const SPEECH_TAIL_MS = 400;

/**
 * The chat box whose voice panel is open. Every chat box has its own
 * VoiceButton (a session's, the Chat page's, a side sheet's), but there is
 * one microphone and one voice: opening the panel in one closes it in another.
 */
let voicePanelOwner: { end: () => void } | null = null;

/**
 * Whether `el` is on the page showing. App.tsx keeps other pages, the tabs
 * not in front and the chats (shell/KeptOpen.tsx) mounted under `hidden`, so a
 * chat box on a page left behind is still in the document, only hidden.
 */
export function onShownPage(el: Element | null): boolean {
  return !!el && el.isConnected && !el.closest(".hidden, [hidden]");
}

/**
 * `onShownPage` for `ref`, kept current while `watching`: looked at again
 * (once a frame at most) whenever a class or `hidden` changes in the page,
 * which is how App.tsx shows and hides its pages.
 */
export function useOnShownPage(ref: RefObject<Element | null>, watching: boolean): boolean {
  const [shown, setShown] = useState(true);
  useEffect(() => {
    if (!watching) return;
    let frame = 0;
    const check = () => {
      frame = 0;
      setShown(onShownPage(ref.current));
    };
    check();
    const observer = new MutationObserver(() => {
      if (!frame) frame = requestAnimationFrame(check);
    });
    observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["class", "hidden"] });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [watching]);
  return shown;
}
import {
  AUTO_SEND_CHOICES,
  dictationLanguage,
  loadVoicePreferences,
  saveAutoSendMs,
  saveSpokenSend,
  subscribeVoicePreferences,
} from "../model/voicePreferences";
import { clearError, reportError } from "../../notifications/model/errorNotices";
import { recheckVoiceStatus, useVoiceStatus, voiceReady } from "./useVoiceStatus";
import { VoiceWaves } from "./VoiceWaves";
import type { VoiceStatus } from "../model/voiceEngine";

const prefsSnapshot = () => JSON.stringify(loadVoicePreferences());

/** What stops voice now, in words; null when it is ready. */
function unavailableText(status: VoiceStatus | null): string | null {
  if (!status) return "Checking voice…";
  if (status.unreachable) return `Couldn't reach the Incord engine for voice: ${status.unreachable}`;
  if (!status.available)
    return "Voice needs the Incord engine's voice support, which isn't installed yet. Updating Watchman brings it.";
  if (!status.installed) return "This Incord engine has no speech model yet. Updating Watchman brings it.";
  return null;
}

/**
 * Voice in the chat box, in two parts, as Claude's web composer has them:
 *
 * - the MICROPHONE dictates — what you say is written into the message, and a
 *   last spoken "send" sends it;
 * - the WAVES are hands-free — they open the voice panel (VoiceMode.tsx),
 *   which keeps listening, writes as you speak, sends by itself once you have
 *   been quiet for a moment, and speaks each reply's summary. Pressed again,
 *   they end it. The chevron beside them holds the hands-free options.
 *
 * The Incord engine does the listening, so both wait until it has a voice
 * model, and say what is missing when it has not.
 *
 * Rendered by Composer.tsx, which is the chat box of both session and chat
 * pages.
 */
export function VoiceButton({
  onText,
  onSend,
  disabled = false,
  busy = false,
  sessionId,
}: {
  onText: (text: string) => void;
  onSend?: () => void;
  disabled?: boolean;
  /**
   * The session this chat box belongs to (none on the Chat page): its replies
   * are voice mode's, said wherever the owner is (readAloud.ts `speaksSessionReply`).
   */
  sessionId?: string;
  /** A turn is running (the voice mode shows the agent thinking). */
  busy?: boolean;
}) {
  const status = useVoiceStatus();
  const prefs = JSON.parse(
    useSyncExternalStore(subscribeVoicePreferences, prefsSnapshot, prefsSnapshot),
  ) as ReturnType<typeof loadVoicePreferences>;
  const [state, setState] = useState<DictationState>("idle");
  const [auto, setAuto] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuAnchor = useRef<HTMLSpanElement>(null);
  const [voiceMode, setVoiceMode] = useState(false);
  // The voice panel's figure shows only on this chat box's own page (the
  // owner, 2026-10-30): the session it was opened from, or the Chat page.
  // Elsewhere voice mode goes on, unseen, and is there again on the way back.
  const root = useRef<HTMLSpanElement | null>(null);
  const shownHere = useOnShownPage(root, voiceMode);
  const voiceModeRef = useRef(false);
  voiceModeRef.current = voiceMode;
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const micLevel = useRef(0);

  const handlers = useRef({ onText, onSend });
  handlers.current = { onText, onSend };
  const autoRef = useRef(false);
  autoRef.current = auto;

  // Hands-free: send once the speaker has been quiet for the chosen pause, and
  // never while they are still talking.
  const sendTimer = useRef<number | null>(null);
  const unsent = useRef(false);
  const speaking = useRef(false);
  const cancelSend = () => {
    if (sendTimer.current !== null) window.clearTimeout(sendTimer.current);
    sendTimer.current = null;
  };
  const armSend = () => {
    cancelSend();
    if (!autoRef.current || !unsent.current || speaking.current) return;
    sendTimer.current = window.setTimeout(() => {
      sendTimer.current = null;
      unsent.current = false;
      handlers.current.onSend?.();
    }, loadVoicePreferences().autoSendMs);
  };

  const dictation = useRef<Dictation | null>(null);
  if (!dictation.current) {
    dictation.current = new Dictation(
      {
        onText: (text) => {
          clearError("voice:dictation");
          const spoken = loadVoicePreferences().spokenSend ? spokenSend(text) : { text, send: false };
          if (spoken.text) {
            handlers.current.onText(spoken.text);
            unsent.current = true;
          }
          if (spoken.send) {
            cancelSend();
            unsent.current = false;
            if (!autoRef.current) dictation.current?.stop();
            handlers.current.onSend?.();
            return;
          }
          armSend();
        },
        onState: setState,
        onError: (message) => {
          cancelSend();
          setAuto(false);
          if (voiceModeRef.current) setVoiceError(message);
          reportError("voice:dictation", "Dictation stopped", message);
        },
        onLevel: (level) => {
          micLevel.current = level;
        },
        onSpeaking: (now) => {
          speaking.current = now;
          if (now) cancelSend();
          else armSend();
        },
      },
      () => languageCode(dictationLanguage()),
    );
  }

  /** This chat box is on the page: a voice mode that becomes ready after it is gone must not open. */
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      cancelSend();
      dictation.current?.abort();
      if (voicePanelOwner === panelOwner.current) voicePanelOwner = null;
      if (voiceModeRef.current) setVoiceModeOpen(false);
    };
  }, []);

  // Hands-free hears the room, and a spoken reply is in the room: it would be
  // typed and sent back as the owner's message. Listening pauses while a reply
  // is spoken (dropping anything half-heard) and resumes once it is said.
  const pausedForSpeech = useRef(false);
  useEffect(() => {
    let resume: number | null = null;
    const off = subscribeSpeaking((now) => {
      if (resume !== null) window.clearTimeout(resume);
      resume = null;
      if (now) {
        if (!autoRef.current) return;
        cancelSend();
        unsent.current = false;
        pausedForSpeech.current = true;
        dictation.current?.abort();
      } else if (pausedForSpeech.current) {
        // A moment for the speaker to fall silent before the microphone opens.
        resume = window.setTimeout(() => {
          resume = null;
          pausedForSpeech.current = false;
          if (autoRef.current) dictation.current?.start();
        }, SPEECH_TAIL_MS);
      }
    });
    return () => {
      if (resume !== null) window.clearTimeout(resume);
      off();
    };
  }, []);

  const ready = voiceReady(status);
  const unavailable = unavailableText(status);
  const listening = state !== "idle";
  // Without a model the buttons still look and move like themselves; a press
  // says what is missing, in a notification card, instead of doing nothing.
  // An engine that couldn't be reached is asked again first: it may be back
  // (a restart or an update) since this box last heard (`useVoiceStatus.ts`).
  const whenReady = (go: () => void) => {
    if (ready) return go();
    const explain = (now: VoiceStatus | null) =>
      reportError("voice:unavailable", "Voice isn't available", unavailableText(now) ?? "");
    if (!status?.unreachable) return explain(status);
    void recheckVoiceStatus().then((now) => (voiceReady(now) ? go() : explain(now)));
  };
  useEffect(() => {
    if (ready) clearError("voice:unavailable");
  }, [ready]);

  const startDictation = () => {
    setAuto(false);
    unsent.current = false;
    dictation.current?.start();
  };
  const toggleMic = () => {
    // Pressing to talk interrupts a reply being read out.
    stopSpeaking();
    pausedForSpeech.current = false;
    if (listening && !auto) {
      cancelSend();
      dictation.current?.stop();
    } else whenReady(startDictation);
  };
  const startHandsFree = () => {
    unsent.current = false;
    setVoiceError(null);
    setAuto(true);
    dictation.current?.start();
  };
  const toggleAuto = () => {
    stopSpeaking();
    pausedForSpeech.current = false;
    if (auto) {
      cancelSend();
      setAuto(false);
      dictation.current?.stop();
      return;
    }
    whenReady(startHandsFree);
  };

  /** The waves button: hands-free in the voice panel, with every reply's summary spoken. */
  const openVoiceMode = () =>
    whenReady(() => {
      // Ready only after the engine was asked again (`whenReady`), by which
      // time this box may be gone: opening then would leave voice mode's flag
      // on with no panel and no way to end it, and every reply spoken.
      if (!mounted.current) return;
      // One voice panel in the whole app: another chat box's closes first.
      if (voicePanelOwner && voicePanelOwner !== panelOwner.current) voicePanelOwner.end();
      voicePanelOwner = panelOwner.current;
      setVoiceError(null);
      setVoiceModeOpen(true, sessionId);
      setVoiceMode(true);
      // Sound may start from this tap, and the lines said as each message
      // is sent are made now, so the first one plays at once.
      unlockSpeech();
      prepareAcknowledgements();
      if (!auto) {
        stopSpeaking();
        pausedForSpeech.current = false;
        startHandsFree();
      }
    });
  const endVoiceMode = () => {
    if (voicePanelOwner === panelOwner.current) voicePanelOwner = null;
    stopSpeaking();
    pausedForSpeech.current = false;
    cancelSend();
    setAuto(false);
    dictation.current?.stop();
    micLevel.current = 0;
    setVoiceModeOpen(false);
    setVoiceMode(false);
  };

  // This chat box's entry in `voicePanelOwner`: the object stays the same,
  // its `end` is this render's.
  const panelOwner = useRef({ end: endVoiceMode });
  panelOwner.current.end = endVoiceMode;

  const micLabel = listening && !auto ? "Stop dictating" : (unavailable ?? "Dictate (say “send” or “go” to send)");
  const autoLabel = voiceMode
    ? "End voice mode"
    : (unavailable ?? "Hands-free voice: talk, it sends when you pause and speaks the answer");

  return (
    <span ref={root} className="relative flex items-center gap-0.5">
      {state === "transcribing" ? (
        <span
          role="status"
          className="pointer-events-none absolute right-full mr-2 max-w-[40vw] truncate whitespace-nowrap text-[11px] text-content/45"
        >
          Writing what you said…
        </span>
      ) : null}

      <button
        type="button"
        aria-label={micLabel}
        title={micLabel}
        aria-pressed={listening && !auto}
        disabled={disabled}
        onMouseDown={keepFocus}
        onClick={toggleMic}
        className={`grid size-7 shrink-0 place-items-center rounded-md transition-colors disabled:cursor-default disabled:opacity-50 ${
          listening && !auto ? "text-amber-400" : "text-content hover:bg-content/10"
        }`}
      >
        {state === "transcribing" && !auto ? (
          <LoaderCircle className="size-4 animate-spin" />
        ) : (
          <Mic className={`size-[18px]${listening && !auto ? "animate-pulse" : ""}`} strokeWidth={2} />
        )}
      </button>

      <span ref={menuAnchor} className="flex shrink-0 items-center">
        <button
          type="button"
          aria-label={autoLabel}
          title={autoLabel}
          aria-pressed={voiceMode}
          disabled={disabled && !voiceMode}
          onMouseDown={keepFocus}
          onClick={voiceMode ? endVoiceMode : openVoiceMode}
          className={`group grid h-7 w-7 place-items-center rounded-l-md transition-colors disabled:cursor-default disabled:opacity-50 ${
            auto ? "text-accent" : "text-content hover:bg-content/10"
          }`}
        >
          <VoiceWaves moving={auto} className="size-[18px]" />
        </button>
        <button
          type="button"
          aria-label="Hands-free options"
          title="Hands-free options"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((open) => !open)}
          className="grid h-6.5 w-4 place-items-center rounded-r-md text-content/70 transition-colors hover:bg-content/10 hover:text-content"
        >
          <ChevronDown className="size-3" strokeWidth={2} />
        </button>
      </span>

      {menuOpen ? (
        <Popover
          anchor={menuAnchor}
          side="top"
          align="end"
          gap={6}
          width={260}
          role="menu"
          aria-label="Hands-free options"
          onDismiss={() => setMenuOpen(false)}
          className="p-1"
        >
          <div className="px-2 pt-1.5 pb-1 text-[11px] font-medium text-content/45">Auto sends after a pause of</div>
          {AUTO_SEND_CHOICES.map((choice) => {
            const selected = Number(choice.value) === prefs.autoSendMs;
            return (
              <button
                key={choice.value}
                type="button"
                role="menuitemradio"
                aria-checked={selected}
                onClick={() => saveAutoSendMs(choice.value)}
                className={`flex h-8 w-full items-center rounded-lg px-2 text-left text-[12.5px] ${
                  selected ? "bg-selection text-content" : "text-content/75 hover:bg-content/5 hover:text-content"
                }`}
              >
                {choice.label}
              </button>
            );
          })}
          <div className="my-1 border-t border-stroke" />
          <div className="flex items-center gap-3 px-2 py-1.5">
            <span className="min-w-0 flex-1 text-[12.5px] text-content/75">Say “send” or “go” to send</span>
            <Switch label="Say send or go to send" on={prefs.spokenSend} onChange={saveSpokenSend} />
          </div>
        </Popover>
      ) : null}

      {voiceMode ? (
        <VoiceMode
          shown={shownHere}
          anchor={root}
          dictation={state}
          muted={!auto}
          busy={busy}
          error={voiceError}
          micLevel={() => micLevel.current}
          onToggleMic={toggleAuto}
          onEnd={endVoiceMode}
        />
      ) : null}
    </span>
  );
}
