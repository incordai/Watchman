// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useRef, useState } from "react";
import { LoaderCircle, Mic } from "../../../shared/ui/icons";
import { Modal } from "../../../shared/ui/Modal";
import { Dictation, type DictationState } from "../../voice/model/dictation";
import { fetchVoiceStatus, languageCode } from "../../voice/model/voiceEngine";
import { dictationLanguage } from "../../voice/model/voicePreferences";
import { teachBlockedReason } from "../../voice/ui/TeachVoiceModal";
import { notePhrase } from "../../notes/noteDictation";
import { differences, startingReview, summariseNote, type ProfileProposal } from "../model/aboutYou";
import { defaultSummarisers } from "../model/aboutYouModels";
import { clearNoteDraft, loadNoteDraft, saveNoteDraft } from "../model/aboutYouDraft";
import { parseInterests, profileProblems, type UserProfile } from "../model/userProfile";

const LEVEL_TICK_MS = 80;
const INPUT =
  "h-8 w-full min-w-0 rounded-lg border border-content/15 bg-content/[0.03] px-2.5 text-[13px] text-content outline-none placeholder:text-content/30 focus:border-accent/60";

type Review = { profile: UserProfile; interests: string; heard: ReturnType<typeof differences>; proposal: ProfileProposal; by: string; partial: boolean };

/**
 * "Tell me about yourself": the owner speaks freely, as long as they like; the
 * words appear as they are heard (the chat box's own microphone and speech
 * engine, in phrases at the pauses); a model then writes the facts into the
 * profile's fields, which are shown here to check and change. Nothing is saved
 * here: "Fill in the form" hands the checked fields to the profile form, whose
 * Save is the one that keeps them (model/aboutYou.ts). Audio is not kept; the
 * words stay on this device until they are used or cleared.
 */
export function TellAboutYouModal({
  existing,
  onUse,
  onClose,
}: {
  /** The form as it is now: what is already filled in stays unless changed in the review. */
  existing: UserProfile;
  onUse: (profile: UserProfile) => void;
  onClose: () => void;
}) {
  const [note, setNote] = useState(loadNoteDraft);
  const [dictState, setDictState] = useState<DictationState>("idle");
  const [error, setError] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<string | null>(null);
  const [level, setLevel] = useState(0);
  const [summarising, setSummarising] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const levelRef = useRef(0);
  const wantSummary = useRef(false);
  const noteRef = useRef(note);
  noteRef.current = note;
  const dictation = useRef<Dictation | null>(null);

  const append = (text: string) =>
    setNote((old) => {
      const next = old.trim() ? `${old.trimEnd()} ${text}` : text;
      saveNoteDraft(next);
      return next;
    });

  if (!dictation.current) {
    dictation.current = new Dictation(
      {
        onText: (heard) => {
          const text = notePhrase(heard);
          if (text) append(text);
        },
        onState: setDictState,
        onError: (message) => setError(message),
        onLevel: (value) => {
          levelRef.current = value;
        },
      },
      () => languageCode(dictationLanguage()),
    );
  }
  const listening = dictState !== "idle" && dictation.current.listening;

  const startListening = () => {
    setError(null);
    setNotice(null);
    dictation.current?.start();
  };

  // Opening it starts listening, unless the engine can't hear: then the note can still be typed.
  useEffect(() => {
    let live = true;
    fetchVoiceStatus().then(
      (status) => {
        if (!live) return;
        const reason = teachBlockedReason(status, false);
        if (reason) setBlocked(reason);
        else startListening();
      },
      () => live && setBlocked(teachBlockedReason(null, true)),
    );
    return () => {
      live = false;
      dictation.current?.abort();
    };
  }, []);

  useEffect(() => {
    const tick = window.setInterval(() => setLevel(levelRef.current), LEVEL_TICK_MS);
    return () => window.clearInterval(tick);
  }, []);

  // The last phrase is still being written down after stop; the summary waits for it.
  useEffect(() => {
    if (dictState === "idle" && wantSummary.current) {
      wantSummary.current = false;
      void summarise();
    }
  }, [dictState]);

  const summarise = async () => {
    const text = noteRef.current.trim();
    if (!text) return;
    saveNoteDraft(text);
    setSummarising(true);
    setNotice(null);
    try {
      const result = await summariseNote(text, await defaultSummarisers());
      if (result.kind === "proposal") {
        const start = startingReview(existing, result.proposal.profile);
        setReview({
          profile: start,
          interests: start.interests.join(", "),
          heard: differences(existing, result.proposal.profile),
          proposal: result.proposal,
          by: result.by,
          partial: result.partial,
        });
      } else if (result.kind === "nothing") {
        setNotice("I found nothing about you in that. Your note is kept here: add to it, or fill in the form yourself.");
      } else if (result.reason === "no-model") {
        setNotice(
          "No AI model is ready to write this up (Claude or another connected agent, or Incord Mini). Your note is kept here, on this device. Try again later, or fill in the form yourself.",
        );
      } else {
        setNotice("The AI model couldn't write this up just now. Your note is kept here. Try again, or fill in the form yourself.");
      }
    } finally {
      setSummarising(false);
    }
  };

  const stopAndSummarise = () => {
    if (listening) {
      wantSummary.current = true;
      dictation.current?.stop();
    } else void summarise();
  };

  if (review) {
    const edited: UserProfile = { ...review.profile, interests: parseInterests(review.interests) };
    const problems = profileProblems(edited);
    const set = (key: keyof Omit<UserProfile, "interests">) => (value: string) =>
      setReview((r) => (r ? { ...r, profile: { ...r.profile, [key]: value } } : r));
    const rows: { key: keyof Omit<UserProfile, "interests">; label: string; type?: string }[] = [
      { key: "name", label: "Your name" },
      { key: "job", label: "What you do" },
      { key: "place", label: "Where you live" },
      { key: "country", label: "Country" },
      { key: "dob", label: "Date of birth", type: "date" },
    ];
    return (
      <Modal title="Is this right?" description="Check it, change anything, then fill in the form." size="md" onClose={onClose}>
        <div className="flex flex-col gap-3 p-4 text-[13px] leading-[1.5]">
          <p className="text-[12px] text-content/55">
            Written from what you said{review.by ? `, by ${review.by}` : ""}. Only facts about you; nothing is saved until
            you press Save on the form.
          </p>
          {rows.map((row) => (
            <label key={row.key} className="flex min-w-0 flex-col gap-1">
              <span className="text-[11.5px] text-content/55">{row.label}</span>
              <input
                className={INPUT}
                type={row.type ?? "text"}
                value={review.profile[row.key]}
                onChange={(e) => set(row.key)(e.target.value)}
              />
              {review.heard[row.key] ? (
                <span className="flex items-center gap-2 text-[11.5px] text-content/55">
                  You said “{review.heard[row.key]}”.
                  <button type="button" className="btn btn-sm" onClick={() => set(row.key)(review.heard[row.key]!)}>
                    Use this
                  </button>
                </span>
              ) : null}
              {problems[row.key] ? <span className="text-[11px] text-red-300/90">{problems[row.key]}</span> : null}
            </label>
          ))}
          <label className="flex min-w-0 flex-col gap-1">
            <span className="text-[11.5px] text-content/55">Interests</span>
            <input
              className={INPUT}
              value={review.interests}
              onChange={(e) => setReview((r) => (r ? { ...r, interests: e.target.value } : r))}
              placeholder="Separated by commas"
            />
            {problems.interests ? <span className="text-[11px] text-red-300/90">{problems.interests}</span> : null}
          </label>
          {review.proposal.ignored.length ? (
            <p className="text-[11.5px] text-content/55">
              Left out, because it asks the AI to do something instead of saying who you are:{" "}
              {review.proposal.ignored.map((line) => `“${line}”`).join(", ")}.
            </p>
          ) : null}
          {review.partial ? (
            <p className="text-[11.5px] text-content/55">Your note was long, so only part of it could be read. Check for what is missing.</p>
          ) : null}
          <div className="flex justify-between gap-2">
            <button type="button" className="btn btn-sm" onClick={() => setReview(null)}>
              Back to my note
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => {
                clearNoteDraft();
                onUse(edited);
                onClose();
              }}
            >
              Fill in the form
            </button>
          </div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal
      title="Tell me about yourself"
      description="Speak freely, like a note: what you do, what you like, anything."
      size="md"
      onClose={onClose}
    >
      <div className="flex flex-col gap-3 p-4 text-[13px] leading-[1.5]">
        {blocked ? (
          <p role="alert" className="text-[12.5px] text-red-400">
            {blocked} You can still type your note below.
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="text-[12.5px] text-red-400">
            {error}
          </p>
        ) : null}
        {notice ? (
          <p role="status" className="text-[12.5px] text-amber-300/90">
            {notice}
          </p>
        ) : null}
        <textarea
          className="min-h-40 w-full resize-y rounded-lg border border-content/15 bg-content/[0.03] p-2.5 text-[13px] text-content outline-none placeholder:text-content/30 focus:border-accent/60"
          value={note}
          onChange={(e) => {
            setNote(e.target.value);
            saveNoteDraft(e.target.value);
          }}
          placeholder={listening ? "Listening… your words appear here as you pause." : "Your words appear here."}
          aria-label="What you said"
        />
        <div className="flex items-center gap-3 text-[12px] text-content/55">
          {listening ? (
            <>
              <Mic className="size-4 animate-pulse text-red-400" strokeWidth={2} />
              <span className="text-red-400">Listening</span>
              <span
                role="meter"
                aria-label="Microphone level"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(level * 100)}
                className="h-1.5 w-20 overflow-hidden rounded-full bg-content/10"
              >
                <span className="block h-full bg-red-400 transition-[width]" style={{ width: `${Math.round(level * 100)}%` }} />
              </span>
            </>
          ) : dictState === "transcribing" ? (
            <>
              <LoaderCircle className="size-4 animate-spin" />
              Writing down the last words…
            </>
          ) : (
            <span>Not listening. No recording is kept; the words stay on this device until you use or clear them.</span>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex gap-2">
            {listening ? (
              <button type="button" className="btn btn-sm" onClick={() => dictation.current?.stop()}>
                Stop
              </button>
            ) : (
              <button type="button" className="btn btn-sm" disabled={blocked !== null || summarising} onClick={startListening}>
                {note.trim() ? "Record more" : "Record"}
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm"
              disabled={!note.trim() || summarising}
              onClick={() => {
                dictation.current?.abort();
                setNote("");
                clearNoteDraft();
                setNotice(null);
              }}
            >
              Start over
            </button>
          </div>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={!note.trim() || summarising || dictState === "transcribing"}
            onClick={stopAndSummarise}
          >
            {summarising ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
            {summarising ? "Writing it up…" : "Write it up"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
