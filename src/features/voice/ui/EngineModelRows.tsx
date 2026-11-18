// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { LoaderCircle } from "../../../shared/ui/icons";
import { reasonText } from "../../notifications/model/errorNotices";
import {
  downloadSentence,
  fetchModels,
  isUnderWay,
  isWaiting,
  percentDone,
  type EngineModel,
} from "../model/modelDownloads";

type Row = ComponentType<{ label: string; description: string; children?: ReactNode }>;

/** Asked again this often while a model is coming, and rarely while the engine waits to retry. */
const WORKING_POLL_MS = 2_000;
const WAITING_POLL_MS = 30_000;
const UNREACHABLE_POLL_MS = 15_000;

/** What each model is for, in the owner's words; the state follows it. */
const PURPOSE: Record<string, string> = {
  speech: "Turns what you say into text, for the microphone in the chat box.",
  voice: "Reads replies aloud in the Incord voice.",
  language: "Incord Mini, a small chat model that runs on this computer. It is loaded only when you use it.",
  text: "Reads the text in pictures.",
  search: "Finds the memory that belongs to what you are doing.",
};

/** The order they are shown, and the order the engine fetches them. */
const ORDER = ["speech", "voice", "language", "text", "search"];

/**
 * Settings › Voice › Models: every model the Incord engine keeps and where it
 * stands, read from the engine. The engine downloads them itself, one at a
 * time in the background, so there is nothing to press: this only says what is
 * happening, as the engine reports it. `Row` is VoicePage.tsx's setting row.
 * `onSpeechReady` is called when the speech model lands, so the microphone's
 * own status is read again at once.
 */
export function EngineModelRows({
  Row,
  onSpeechReady,
}: {
  Row: Row;
  onSpeechReady: () => void;
}) {
  const [models, setModels] = useState<EngineModel[] | null>(null);
  const [unreachable, setUnreachable] = useState<string | null>(null);
  const speechWasReady = useRef<boolean | null>(null);
  const announce = useRef(onSpeechReady);
  announce.current = onSpeechReady;

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const ask = async () => {
      let wait = UNREACHABLE_POLL_MS;
      try {
        const next = await fetchModels();
        if (!live) return;
        setModels(next);
        setUnreachable(null);
        const speech = next.find((m) => m.id === "speech");
        const ready = speech?.download.state === "ready";
        if (speechWasReady.current === false && ready) announce.current();
        if (speech) speechWasReady.current = ready;
        wait = next.some((m) => isUnderWay(m.download))
          ? WORKING_POLL_MS
          : next.some((m) => isWaiting(m.download))
            ? WAITING_POLL_MS
            : 0;
      } catch (reason) {
        if (!live) return;
        setUnreachable(reasonText(reason) || "no answer");
      }
      if (live && wait > 0) timer = setTimeout(() => void ask(), wait);
    };
    void ask();
    return () => {
      live = false;
      if (timer !== null) clearTimeout(timer);
    };
  }, []);

  if (!models) {
    return (
      <Row
        label="Models"
        description={
          unreachable === null
            ? "Checking the Incord engine…"
            : "Shown once the Incord engine answers."
        }
      >
        {unreachable === null ? <LoaderCircle className="size-4 animate-spin text-content/45" /> : null}
      </Row>
    );
  }
  if (models.length === 0) {
    return (
      <Row
        label="Models"
        description="This Incord engine is too old to download models by itself. Updating Watchman installs an engine that does."
      />
    );
  }
  const sorted = [...models].sort(
    (a, b) => rank(a.id) - rank(b.id),
  );
  return (
    <>
      {sorted.map((m) => (
        <Row key={m.id} label={m.label} description={describe(m)}>
          <ModelState model={m} />
        </Row>
      ))}
    </>
  );
}

const rank = (id: string) => {
  const at = ORDER.indexOf(id);
  return at === -1 ? ORDER.length : at;
};

function describe(m: EngineModel): string {
  const purpose = PURPOSE[m.id] ?? "";
  if (m.download.state === "ready" || m.download.state === "none") {
    return m.download.state === "none" && m.id === "search"
      ? `${purpose} It was not found when the engine started; it is installed with the app and the engine picks it up the next time it starts.`
      : purpose;
  }
  return `${purpose} ${downloadSentence(m.download, m.label)}`.trim();
}

function ModelState({ model }: { model: EngineModel }) {
  const d = model.download;
  if (d.state === "ready") return <span className="text-[12px] text-content/60">Ready</span>;
  if (d.state === "none") return <span className="text-[12px] text-content/45">Not installed</span>;
  if (isWaiting(d)) {
    return <span className="text-[12px] text-amber-400">{d.state === "low_disk" ? "Needs space" : "Waiting"}</span>;
  }
  const pct = d.state === "installing" ? 100 : percentDone(d);
  return (
    <div className="w-32" title={downloadSentence(d, model.label)}>
      <div className="flex items-baseline justify-between gap-2 text-[11px] leading-3 text-content/60">
        <span>{d.state === "installing" ? "Setting up" : d.state === "queued" ? "Queued" : "Downloading"}</span>
        <span className="tabular-nums">{pct === null || d.state === "queued" ? "" : `${pct}%`}</span>
      </div>
      <div
        className="mt-1.5 h-1 overflow-hidden rounded-full bg-content/10"
        role="progressbar"
        aria-label={`${model.label} download`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct ?? 0}
      >
        <span
          className="block h-full rounded-full bg-content/60 transition-[width] duration-300"
          style={{ width: `${d.state === "queued" ? 0 : (pct ?? 0)}%` }}
        />
      </div>
    </div>
  );
}
