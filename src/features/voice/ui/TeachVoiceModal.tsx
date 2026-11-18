// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Check, Mic, X } from "../../../shared/ui/icons";
import { Modal } from "../../../shared/ui/Modal";
import { Dictation } from "../model/dictation";
import {
  addPersonalPhrase,
  clearPersonalPhrases,
  loadPersonalPhrases,
  markChecked,
  personalStatus,
  subscribePersonalPhrases,
} from "../model/personalPhrases";
import { languageCode, type VoiceStatus } from "../model/voiceEngine";
import { dictationLanguage } from "../model/voicePreferences";
import { VOICE_COMMANDS, builtinPhrases, type VoiceCommand } from "../model/voiceCommands";
import {
  TAKES,
  activeTake,
  answerConfirm,
  awaitingConfirm,
  goodTakes,
  hear,
  keepFailed,
  redoTake,
  skipTake,
  startTeach,
  teachFinished,
  tooLong,
  type Take,
  type TeachState,
} from "../model/voiceTeach";

/** The microphone heard nothing in this long: a take too quiet to count as speech never reaches the model. */
const QUIET_HINT_MS = 8_000;
const LEVEL_TICK_MS = 80;

/** Why teaching cannot start, or null. A plain sentence for the popup. */
export function teachBlockedReason(status: VoiceStatus | null, unreachable: boolean): string | null {
  if (unreachable) return "The Incord engine isn't answering, so nothing can be heard. Try again when it is back.";
  if (status && !status.available) return "This Incord engine has no voice support yet. Updating Watchman brings it.";
  if (status && !status.installed) return "This Incord engine has no speech model yet. Updating Watchman brings it.";
  return null;
}

/** The popup's name for a command: the plainest phrase to say. */
const sayFor = (command: VoiceCommand) => builtinPhrases(command)[0];

/**
 * Settings › Voice › Teach your voice. Lists the voice commands with whether
 * they are taught; picking one records three takes through the same path as a
 * real command (`Dictation` in command mode, its word hint) and keeps what the
 * speech model wrote as the owner's own phrase for it (model/voiceTeach.ts
 * decides what may be kept). Audio is not kept.
 */
export function TeachVoiceModal({
  status,
  unreachable,
  onClose,
}: {
  status: VoiceStatus | null;
  unreachable: boolean;
  onClose: () => void;
}) {
  const [teaching, setTeaching] = useState<TeachState | null>(null);
  const blocked = teachBlockedReason(status, unreachable);
  return (
    <Modal
      title="Teach your voice"
      description="Say a command three times so Watchman learns how you say it."
      size="sm"
      onClose={onClose}
    >
      {teaching ? (
        <TeachCommand
          key={teaching.command}
          command={teaching.command}
          initial={teaching}
          onBack={() => setTeaching(null)}
        />
      ) : (
        <CommandList blocked={blocked} onPick={(command) => setTeaching(startTeach(command))} onClose={onClose} />
      )}
    </Modal>
  );
}

const snapshot = () => JSON.stringify(VOICE_COMMANDS.map((command) => personalStatus(command)));

function CommandList({
  blocked,
  onPick,
  onClose,
}: {
  blocked: string | null;
  onPick: (command: VoiceCommand) => void;
  onClose: () => void;
}) {
  const rows = JSON.parse(useSyncExternalStore(subscribePersonalPhrases, snapshot, snapshot)) as ReturnType<
    typeof personalStatus
  >[];
  const anyTaught = rows.some((row) => row.phrases.length > 0 || row.checked);
  return (
    <div className="flex flex-col gap-3 p-4 text-[13px] leading-[1.5]">
      {blocked ? (
        <p role="alert" className="text-[12.5px] text-red-400">
          {blocked}
        </p>
      ) : (
        <p className="text-[12px] text-content/50">
          What you say is turned into text on this computer and kept as words only; no recording is saved. Hands-free
          voice pauses while you teach.
        </p>
      )}
      <ul className="flex flex-col divide-y divide-content/8 rounded-lg border border-content/10">
        {VOICE_COMMANDS.map((command, i) => {
          const row = rows[i];
          const state = row.phrases.length > 0 ? "Taught" : row.checked ? "Works as is" : "Not taught";
          return (
            <li key={command} className="flex items-center gap-3 px-3 py-2">
              <div className="min-w-0 flex-1">
                <div className="font-medium text-content">“{sayFor(command)}”</div>
                <div className="truncate text-[11.5px] text-content/50">
                  {state}
                  {row.phrases.length > 0 ? `: ${row.phrases.map((p) => `“${p}”`).join(", ")}` : ""}
                </div>
              </div>
              {row.phrases.length > 0 || row.checked ? (
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-label={`Clear what you taught for ${sayFor(command)}`}
                  onClick={() => clearPersonalPhrases(command)}
                >
                  Clear
                </button>
              ) : null}
              <button type="button" className="btn btn-sm" disabled={blocked !== null} onClick={() => onPick(command)}>
                Teach
              </button>
            </li>
          );
        })}
      </ul>
      <div className="flex items-center justify-between gap-2">
        <button type="button" className="btn btn-sm" disabled={!anyTaught} onClick={() => clearPersonalPhrases()}>
          Clear all
        </button>
        <button type="button" className="btn btn-primary btn-sm" onClick={onClose}>
          Done
        </button>
      </div>
    </div>
  );
}

function TeachCommand({
  command,
  initial,
  onBack,
}: {
  command: VoiceCommand;
  initial: TeachState;
  onBack: () => void;
}) {
  const [state, setState] = useState(initial);
  const stateRef = useRef(initial);
  const [error, setError] = useState<string | null>(null);
  const [level, setLevel] = useState(0);
  const [quiet, setQuiet] = useState(false);
  const levelRef = useRef(0);
  const dictation = useRef<Dictation | null>(null);

  const apply = useCallback((next: TeachState) => {
    stateRef.current = next;
    setState(next);
    setQuiet(false);
  }, []);

  if (!dictation.current) {
    dictation.current = new Dictation(
      {
        // Only what was heard matters here; a matched command must not also act.
        onText: () => undefined,
        onState: () => undefined,
        onError: (message) => setError(message),
        onLevel: (value) => {
          levelRef.current = value;
        },
        onHeard: (text) => {
          const outcome = hear(stateRef.current, text, loadPersonalPhrases());
          const kept = !outcome.save || addPersonalPhrase(command, outcome.save);
          apply(kept ? outcome.state : keepFailed(outcome.state, outcome.save!));
        },
        // A take of more speaking than a command is dropped unheard: say so at once.
        onTooLong: () => apply(tooLong(stateRef.current)),
      },
      () => languageCode(dictationLanguage()),
    );
    dictation.current.setCommandsOnly(true);
  }

  // The same microphone as a real command; leaving the popup closes it.
  useEffect(() => {
    const voice = dictation.current!;
    return () => voice.abort();
  }, []);

  const finished = teachFinished(state);
  const waiting = activeTake(state) !== null;
  useEffect(() => {
    const voice = dictation.current!;
    if (waiting && !voice.listening) {
      setError(null);
      voice.start();
    } else if (!waiting && voice.listening) {
      voice.stop();
    }
  }, [waiting]);

  useEffect(() => {
    if (finished && goodTakes(state) > 0) markChecked(command);
  }, [finished, state, command]);

  useEffect(() => {
    const tick = window.setInterval(() => setLevel(levelRef.current), LEVEL_TICK_MS);
    return () => window.clearInterval(tick);
  }, []);

  const at = activeTake(state);
  useEffect(() => {
    if (at === null || error) return;
    const timer = window.setTimeout(() => setQuiet(true), QUIET_HINT_MS);
    return () => window.clearTimeout(timer);
  }, [at, error, state]);

  const confirming = awaitingConfirm(state);
  const confirmed = confirming === null ? null : state.takes[confirming].heard;

  return (
    <div className="flex flex-col gap-3.5 p-4 text-[13px] leading-[1.5]">
      <p className="text-content">
        Say <span className="font-medium">“{sayFor(command)}”</span> {TAKES} times
        <span className="text-content/50">, one after another, as you would say it to the voice.</span>
      </p>

      {error ? (
        <div className="flex items-start gap-3">
          <p role="alert" className="min-w-0 flex-1 text-[12.5px] text-red-400">
            {error}
          </p>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              setError(null);
              dictation.current?.start();
            }}
          >
            Try again
          </button>
        </div>
      ) : null}

      <ol className="flex flex-col gap-2">
        {state.takes.map((take, i) => (
          <TakeRow
            key={i}
            index={i}
            take={take}
            active={at === i && !error}
            level={level}
            quiet={quiet && at === i}
            onRedo={() => {
              setError(null);
              apply(redoTake(stateRef.current, i));
            }}
          />
        ))}
      </ol>

      {confirmed !== null ? (
        <div className="rounded-lg border border-amber-400/40 bg-amber-400/8 p-3 text-[12.5px]">
          <p className="text-content">
            Let “{confirmed}” mean <span className="font-medium">{command}</span>? It would answer an approval request
            when you say it, so keep it only if you say it on purpose. The voice repeats it back when it acts.
          </p>
          <div className="mt-2.5 flex gap-2">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => {
                const outcome = answerConfirm(stateRef.current, true);
                const kept = !outcome.save || addPersonalPhrase(command, outcome.save, true);
                apply(kept ? outcome.state : keepFailed(outcome.state, outcome.save!));
              }}
            >
              Yes, keep it
            </button>
            <button type="button" className="btn btn-sm" onClick={() => apply(answerConfirm(stateRef.current, false).state)}>
              No
            </button>
          </div>
        </div>
      ) : null}

      {finished ? (
        <p className="text-[12.5px] text-content/70">
          {goodTakes(state) === 0
            ? "Nothing was kept. Pick it again to retry."
            : `${goodTakes(state)} of ${TAKES} takes understood or kept.`}
        </p>
      ) : null}

      <div className="flex justify-between gap-2">
        <button
          type="button"
          className="btn btn-sm"
          disabled={at === null && confirming === null}
          onClick={() => apply(skipTake(stateRef.current))}
        >
          Skip
        </button>
        <button type="button" className="btn btn-primary btn-sm" onClick={onBack}>
          Done
        </button>
      </div>
    </div>
  );
}

function TakeRow({
  index,
  take,
  active,
  level,
  quiet,
  onRedo,
}: {
  index: number;
  take: Take;
  active: boolean;
  level: number;
  quiet: boolean;
  onRedo: () => void;
}) {
  const settled = take.status === "good" || take.status === "saved" || take.status === "declined" || take.status === "skipped";
  return (
    <li className="rounded-lg border border-content/10 px-3 py-2">
      <div className="flex items-center gap-2.5">
        <span className="grid size-5 shrink-0 place-items-center text-content/60" aria-hidden="true">
          {take.status === "good" || take.status === "saved" ? (
            <Check className="size-4 text-emerald-400" strokeWidth={2} />
          ) : take.status === "retry" || take.status === "declined" ? (
            <X className="size-4 text-red-400" strokeWidth={2} />
          ) : (
            <Mic className={`size-4 ${active ? "animate-pulse text-red-400" : ""}`} strokeWidth={2} />
          )}
        </span>
        <span className="min-w-0 flex-1 text-content">
          Take {index + 1} of {TAKES}
          {active ? <span className="ml-2 text-[12px] text-red-400">Recording. Say it now.</span> : null}
        </span>
        {active ? (
          <span
            role="meter"
            aria-label="Microphone level"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(level * 100)}
            className="h-1.5 w-16 overflow-hidden rounded-full bg-content/10"
          >
            <span className="block h-full bg-red-400 transition-[width]" style={{ width: `${Math.round(level * 100)}%` }} />
          </span>
        ) : null}
        {settled ? (
          <button type="button" className="btn btn-sm" onClick={onRedo}>
            Redo
          </button>
        ) : null}
      </div>
      {take.message ? <p className="mt-1 pl-7.5 text-[12px] text-content/60">{take.message}</p> : null}
      {quiet ? (
        <p className="mt-1 pl-7.5 text-[12px] text-content/50">Nothing heard yet. Say it a little louder or closer.</p>
      ) : null}
    </li>
  );
}
