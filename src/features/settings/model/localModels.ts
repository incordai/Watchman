// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { formatBytes } from "../../../app/engineGate";
import { record } from "../../memory/model/memoryEngine";
import {
  isUnderWay,
  parseDownload,
  percentDone,
  type ModelDownload,
} from "../../voice/model/modelDownloads";

/*
 * Settings › Local models: every model the Incord engine keeps on this
 * computer, turned from the engine's status (`GET /v1/memory/models/status`,
 * `ENGINE_API.voice.models`) into the rows the page draws. Pure: nothing here
 * reads the engine or the settings file, so it is tested on its own
 * (`localModels.test.ts`). `localModelsApi.ts` fetches and saves; the page is
 * `ui/LocalModelsSettings.tsx`.
 *
 * Several fields are newer than the engine's first status (`choice`,
 * `installed`, `offered`, `restart_needed`); an engine without them still gets
 * its rows, with what it did say.
 */

/**
 * The model with a choice: speech (Fast, Small or both). The embedder and reranker and the Mini
 * LLM ship at q4 only (the owner, 2026-11-10), so they have none.
 */
export type SwitchModel = "speech";

/** What the settings file chooses now, one word per switch (`local_models.rs` `Choices`). */
export interface LocalChoices {
  speech: string;
}

/** One version of a model the engine can fetch. */
export interface OfferedVersion {
  archive: string;
  archiveBytes: number;
  unpackedBytes: number;
}

/** One model as the engine reports it. */
export interface EngineLocalModel {
  id: string;
  label: string;
  download: ModelDownload;
  /** The choice the engine runs on; null when it has none for this model or is too old to say. */
  choice: string | null;
  /**
   * The version in place: the archive's name, "custom" for a whole model of the owner's whose
   * version cannot be told; null when absent.
   */
  installed: string | null;
  offered: OfferedVersion[];
  /** A newly fetched model waits for the engine to start again before it is used. */
  restartNeeded: boolean;
  /**
   * The progress of a replacement (a newer pack) while the one in place still reads ready; null
   * when none is being fetched, or the engine is too old to say.
   */
  switching: ModelDownload | null;
}

export interface EngineLocalModels {
  models: EngineLocalModel[];
  /** Any model needs the engine restarted, or the engine said so for the whole list. */
  restartNeeded: boolean;
}

const count = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;

const word = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

function parseOffered(value: unknown): OfferedVersion[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const v = record(item);
    const archive = word(v.archive);
    if (!archive) return [];
    return [
      {
        archive,
        archiveBytes: count(v.archive_bytes),
        unpackedBytes: count(v.unpacked_bytes),
      },
    ];
  });
}

/**
 * The engine's status body. Called by `localModelsApi.ts` `fetchLocalModels`
 * and `replanModels`. A model without an id is dropped; one without a
 * `download` counts as not installed; the newer fields default to "unknown"
 * (null, none, false) so an older engine still lists its models.
 */
export function parseLocalModels(body: unknown): EngineLocalModels {
  const top = record(body);
  const list = Array.isArray(top.models) ? top.models : [];
  const models: EngineLocalModel[] = [];
  for (const item of list) {
    const m = record(item);
    const id = word(m.id);
    if (!id) continue;
    models.push({
      id,
      label: word(m.label) ?? id,
      download: parseDownload(m.download) ?? {
        state: "none",
        receivedBytes: 0,
        totalBytes: 0,
        reason: "",
        retryInSecs: null,
      },
      choice: word(m.choice),
      installed: word(m.installed),
      offered: parseOffered(m.offered),
      restartNeeded: m.restart_needed === true,
      switching: parseDownload(record(m.switching).download),
    });
  }
  return { models, restartNeeded: top.restart_needed === true || models.some((m) => m.restartNeeded) };
}

/* ---------- what the page shows ---------- */

/** Where a model stands, in the order a person cares about it. */
export type RowStateKind =
  | "ready"
  | "downloading"
  | "installing"
  | "queued"
  | "waiting"
  | "failed"
  | "absent"
  | "unknown";

export interface RowState {
  kind: RowStateKind;
  /** One short line: "Ready", "Downloading 40%", "Failed: <the engine's message>". */
  text: string;
  /** Whole percent while downloading, when the size is known. */
  percent: number | null;
}

/** One size line of one offered version. */
export interface VersionLine {
  /** "120 MB to download, 310 MB on disk". */
  text: string;
}

/** One model file set inside a row: a row of speech has two, Fast and Small. */
export interface RowPart {
  /** "Fast" / "Small" for speech; null where the row is the model. */
  label: string | null;
  /** The installed version, or "Not installed". */
  installed: string;
  versions: VersionLine[];
  state: RowState;
}

export interface ChoiceControl {
  model: SwitchModel;
  /** The accessible name of the switch. */
  label: string;
  value: string;
  options: { value: string; label: string }[];
}

export interface LocalModelRow {
  /** "search", "language", "speech", "voice" or "text"; the engine's own id for any other. */
  id: string;
  name: string;
  /** What it is for. */
  purpose: string;
  /** The switch; null where the model has one version and nothing to choose. */
  choice: ChoiceControl | null;
  parts: RowPart[];
  /** The engine runs an older model until it starts again. */
  restartNeeded: boolean;
  /** A hint for the row (an older engine that may ignore the choice); null when there is none. */
  note: string | null;
}

const SPEECH_OPTIONS = [
  { value: "fast", label: "Fast" },
  { value: "small", label: "Small" },
  { value: "both", label: "Both" },
];

/** The models the page names, in its order; any other id the engine lists follows them. */
const CATALOG: { id: string; name: string; purpose: string }[] = [
  {
    id: "search",
    name: "Memory embedder and reranker",
    purpose: "Finds the memories and code that answer a question: it reads text into numbers and ranks what it found.",
  },
  {
    id: "language",
    name: "Mini LLM",
    purpose: "A small language model that runs on this computer for quick jobs that need no cloud.",
  },
  {
    id: "speech",
    name: "Speech to text",
    purpose: "Turns what you say into text for the microphone in the chat box.",
  },
  {
    id: "voice",
    name: "Voice (text to speech)",
    purpose: "Reads answers aloud.",
  },
  {
    id: "text",
    name: "Text recognition (OCR)",
    purpose: "Reads the words in images and screenshots.",
  },
];

/**
 * The owner, 2026-11-15: the chat box sends the engine the open project's folder, and the engine puts
 * that project's own words before what the model expects to hear (engine `models/stt_words.rs`). Only
 * the Small model reads them; said beside the choice, so the choice is made knowing it.
 */
export const PROJECT_WORDS_NOTE =
  "The open project's own words (its name, its documents' titles, its roadmap's terms) help only the Small model hear them; Fast does not take them.";

/** The speech models by the engine's ids, with what the page calls each. */
const SPEECH_PARTS: { id: string; label: string; choice: string }[] = [
  { id: "speech", label: "Fast", choice: "fast" },
  { id: "speech-small", label: "Small", choice: "small" },
];

const DEFAULT_CHOICE: Record<SwitchModel, string> = { speech: "fast" };

function waitText(seconds: number): string {
  if (seconds < 90) return `${Math.max(1, Math.round(seconds))} seconds`;
  if (seconds < 5400) return `${Math.round(seconds / 60)} minutes`;
  return `${Math.round(seconds / 3600)} hours`;
}

/**
 * Where a download stands, in one line. Called by `partOf`. `reason` is the
 * engine's own message, shown as it came.
 */
export function stateOf(download: ModelDownload): RowState {
  const reason = download.reason ? `: ${download.reason}` : "";
  const again = download.retryInSecs === null ? "" : ` (trying again in ${waitText(download.retryInSecs)})`;
  switch (download.state) {
    case "ready":
      return { kind: "ready", text: "Ready", percent: null };
    case "downloading": {
      const percent = percentDone(download);
      return {
        kind: "downloading",
        text: percent === null ? "Downloading" : `Downloading ${percent}%`,
        percent,
      };
    }
    case "installing":
      return { kind: "installing", text: "Downloaded, being set up", percent: null };
    case "queued":
      return { kind: "queued", text: "Queued", percent: null };
    case "low_disk":
      return { kind: "waiting", text: `Waiting for room${reason}${again}`, percent: null };
    case "blocked":
      return { kind: "failed", text: `Blocked${reason}${again}`, percent: null };
    case "failed":
      return { kind: "failed", text: `Failed${reason}${again}`, percent: null };
    case "none":
      return { kind: "absent", text: "Not installed", percent: null };
  }
}

/** One offered version as a line: "120 MB to download, 310 MB on disk". */
export function versionLine(offered: OfferedVersion): VersionLine {
  return { text: `${formatBytes(offered.archiveBytes)} to download, ${formatBytes(offered.unpackedBytes)} on disk` };
}

/** What the owner's own model is called where its version cannot be told. */
const CUSTOM_MODEL = "Custom (your own model)";

/**
 * The state of a replacement being fetched while the model in place still reads ready:
 * "Switching to the new version: 40%", or what it is waiting for or failed on. Null when
 * nothing is being fetched. Called by `partOf`.
 */
function switchingState(model: EngineLocalModel): RowState | null {
  const sw = model.switching;
  if (!sw || sw.state === "ready" || sw.state === "none") return null;
  const state = stateOf(sw);
  const target = "the new version";
  return {
    ...state,
    text: state.percent === null ? `Switching to ${target}: ${state.text}` : `Switching to ${target}: ${state.percent}%`,
  };
}

function partOf(label: string | null, model: EngineLocalModel): RowPart {
  const state = switchingState(model) ?? stateOf(model.download);
  const installed =
    model.installed === "custom"
      ? CUSTOM_MODEL
      : (model.installed ?? (stateOf(model.download).kind === "ready" ? "Installed" : "Not installed"));
  return { label, installed, versions: model.offered.map(versionLine), state };
}

const UNKNOWN_STATE: RowState = {
  kind: "unknown",
  text: "This engine has not reported it",
  percent: null,
};

const UNKNOWN_PART: RowPart = { label: null, installed: "Not installed", versions: [], state: UNKNOWN_STATE };

/**
 * The choice a switch shows: what the settings file holds (it is what was just
 * saved, so the switch moves at once), else what the engine runs on, else the
 * default. For speech either speech id may carry it. Called by `localModelRows`.
 */
export function chosenFor(model: SwitchModel, engine: EngineLocalModel[], local: LocalChoices | null): string {
  const saved = local?.[model];
  if (saved) return saved;
  const ids = model === "speech" ? SPEECH_PARTS.map((p) => p.id) : [model];
  for (const id of ids) {
    const said = engine.find((m) => m.id === id)?.choice;
    if (said) return said;
  }
  return DEFAULT_CHOICE[model];
}

/** The speech models a choice wants fetched, by the engine's ids. */
export function speechWanted(choice: string): string[] {
  if (choice === "both") return SPEECH_PARTS.map((p) => p.id);
  return SPEECH_PARTS.filter((p) => p.choice === choice).map((p) => p.id);
}

/**
 * Every row of the page, in order: the five known models, then any other the
 * engine lists. `engine` is null before the engine has answered (or while it
 * cannot); `local` is what the settings file chooses, null where it could not
 * be read. Called by `ui/LocalModelsSettings.tsx`.
 */
export function localModelRows(engine: EngineLocalModels | null, local: LocalChoices | null): LocalModelRow[] {
  const models = engine?.models ?? [];
  const find = (id: string) => models.find((m) => m.id === id);
  const olderEngine = engine !== null && models.length > 0 && models.every((m) => m.choice === null && m.offered.length === 0);
  const olderNote = olderEngine ? "This engine is older than Watchman and may not follow the choice." : null;
  // The top-level flag alone (an engine that does not say which) is about the search model.
  const searchRestart = (engine?.restartNeeded ?? false) && !models.some((m) => m.restartNeeded);

  // A machine without the memory for the Mini LLM (under 10 GB: the engine's `models::local_llm_fits`)
  // is not offered it: the engine leaves it out of its list, and the page leaves out its row (the
  // owner, 2026-11-11: "it should not even mention it"). Before the engine answers it shows as not reported.
  const offered = (id: string) => id !== "language" || models.length === 0 || find(id) !== undefined;
  const rows: LocalModelRow[] = CATALOG.filter((entry) => offered(entry.id)).map((entry): LocalModelRow => {
    if (entry.id === "speech") {
      const value = chosenFor("speech", models, local);
      const wanted = speechWanted(value);
      const parts = SPEECH_PARTS.flatMap((p): RowPart[] => {
        const model = find(p.id);
        if (!model) return wanted.includes(p.id) ? [{ ...UNKNOWN_PART, label: p.label }] : [];
        return wanted.includes(p.id) || model.download.state !== "none" ? [partOf(p.label, model)] : [];
      });
      return {
        id: entry.id,
        name: entry.name,
        purpose: entry.purpose,
        choice: {
          model: "speech",
          label: "Speech to text version",
          value,
          options: SPEECH_OPTIONS,
        },
        parts,
        restartNeeded: SPEECH_PARTS.some((p) => find(p.id)?.restartNeeded === true),
        note: olderNote ? `${olderNote} ${PROJECT_WORDS_NOTE}` : PROJECT_WORDS_NOTE,
      };
    }
    // The embedder and reranker and the Mini LLM ship at q4 only (the owner, 2026-11-10), so no
    // row but speech has a switch.
    const model = find(entry.id);
    return {
      id: entry.id,
      name: entry.name,
      purpose: entry.purpose,
      choice: null,
      parts: [model ? partOf(null, model) : UNKNOWN_PART],
      restartNeeded: model?.restartNeeded === true || (entry.id === "search" && searchRestart),
      note: null,
    };
  });

  const known = new Set([...CATALOG.map((c) => c.id), ...SPEECH_PARTS.map((p) => p.id)]);
  for (const model of models) {
    if (known.has(model.id)) continue;
    rows.push({
      id: model.id,
      name: model.label,
      purpose: "",
      choice: null,
      parts: [partOf(null, model)],
      restartNeeded: model.restartNeeded,
      note: null,
    });
  }
  return rows;
}

/**
 * The line over the restart button, or null when nothing needs a restart. The
 * search model reads "Restart the engine to use the new search model". Called by
 * `ui/LocalModelsSettings.tsx`.
 */
export function restartText(rows: LocalModelRow[]): string | null {
  const names = rows
    .filter((row) => row.restartNeeded)
    .map((row) => (row.id === "search" ? "memory embedder and reranker" : row.name.replace(/ \(.*\)$/, "")));
  return names.length === 0 ? null : `Restart the engine to use the new ${names.join(" and ")}`;
}

/**
 * Whether the engine is fetching something, so the page asks again in a few
 * seconds. Called by `ui/LocalModelsSettings.tsx`; reads `isUnderWay` from
 * `voice/model/modelDownloads.ts`.
 */
export function anythingUnderWay(engine: EngineLocalModels | null): boolean {
  return engine?.models.some((m) => isUnderWay(m.download) || (m.switching !== null && isUnderWay(m.switching))) ?? false;
}
