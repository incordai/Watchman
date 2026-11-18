// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  anythingUnderWay,
  chosenFor,
  localModelRows,
  parseLocalModels,
  restartText,
  speechWanted,
  stateOf,
  versionLine,
  type LocalChoices,
} from "./localModels";

const download = (state: string, extra: Record<string, unknown> = {}) => ({
  state,
  received_bytes: 0,
  total_bytes: 0,
  ...extra,
});

/** One model as the newest engine sends it. */
const full = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  label: `${id} label`,
  download: download("ready"),
  choice: null,
  installed: null,
  offered: [],
  restart_needed: false,
  ...extra,
});

const MB = 1_000_000;
/** One offered pack as the engine sends it. Spec change (2026-11-10, q4 only): no precision. */
const offer = (archive: string, archiveMb: number, unpackedMb: number) => ({
  archive,
  archive_bytes: archiveMb * MB,
  unpacked_bytes: unpackedMb * MB,
});

const rowsFor = (models: unknown[], local: LocalChoices | null = null) =>
  localModelRows(parseLocalModels({ models }), local);
const row = (rows: ReturnType<typeof rowsFor>, id: string) => rows.find((r) => r.id === id)!;

describe("parseLocalModels", () => {
  it("reads the newer fields", () => {
    const parsed = parseLocalModels({
      models: [
        full("search", {
          installed: "rag-q4-v3.tar.gz",
          offered: [offer("rag-q4-v3.tar.gz", 120, 310)],
          restart_needed: true,
        }),
      ],
    });
    expect(parsed.restartNeeded).toBe(true);
    expect(parsed.models[0]).toMatchObject({
      id: "search",
      choice: null,
      installed: "rag-q4-v3.tar.gz",
      restartNeeded: true,
    });
    expect(parsed.models[0].offered).toEqual([{ archive: "rag-q4-v3.tar.gz", archiveBytes: 120 * MB, unpackedBytes: 310 * MB }]);
  });

  it("still lists a model from an engine that sends only id, label and download", () => {
    const parsed = parseLocalModels({ models: [{ id: "search", label: "Search", download: download("ready") }] });
    expect(parsed.models).toHaveLength(1);
    expect(parsed.models[0]).toMatchObject({
      choice: null,
      installed: null,
      offered: [],
      restartNeeded: false,
    });
    expect(parsed.restartNeeded).toBe(false);
  });

  it("takes a restart flag said once for the whole answer, and drops what has no id", () => {
    const parsed = parseLocalModels({ restart_needed: true, models: [{ label: "no id" }, full("voice")] });
    expect(parsed.models.map((m) => m.id)).toEqual(["voice"]);
    expect(parsed.restartNeeded).toBe(true);
  });

  it("treats a body that is not a status as no models", () => {
    expect(parseLocalModels(null)).toEqual({ models: [], restartNeeded: false });
    expect(parseLocalModels({ models: "nope" })).toEqual({ models: [], restartNeeded: false });
  });
});

describe("stateOf", () => {
  const parse = (d: Record<string, unknown>) => parseLocalModels({ models: [full("search", { download: d })] }).models[0].download;

  it("says each state in a line", () => {
    expect(stateOf(parse(download("ready")))).toEqual({ kind: "ready", text: "Ready", percent: null });
    expect(stateOf(parse(download("queued")))).toMatchObject({ kind: "queued", text: "Queued" });
    expect(stateOf(parse(download("installing")))).toMatchObject({ kind: "installing" });
    expect(stateOf(parse(download("none")))).toMatchObject({ kind: "absent", text: "Not installed" });
  });

  it("gives the percent while downloading, and none until the size is known", () => {
    expect(stateOf(parse(download("downloading", { received_bytes: 40, total_bytes: 160 })))).toEqual({
      kind: "downloading",
      text: "Downloading 25%",
      percent: 25,
    });
    expect(stateOf(parse(download("downloading")))).toEqual({
      kind: "downloading",
      text: "Downloading",
      percent: null,
    });
  });

  it("carries the engine's message for a download that is waiting for room or failed", () => {
    expect(
      stateOf(parse(download("low_disk", { reason: "needs 2 GB free", retry_in_secs: 600 }))),
    ).toEqual({ kind: "waiting", text: "Waiting for room: needs 2 GB free (trying again in 10 minutes)", percent: null });
    expect(stateOf(parse(download("failed", { reason: "the server said 503" })))).toEqual({
      kind: "failed",
      text: "Failed: the server said 503",
      percent: null,
    });
    expect(stateOf(parse(download("blocked", { reason: "no network" }))).kind).toBe("failed");
  });
});

describe("sizes", () => {
  it("says the download and the disk size of the version offered", () => {
    expect(versionLine({ archive: "a", archiveBytes: 1_200_000_000, unpackedBytes: 640 * MB })).toEqual({
      text: "1.2 GB to download, 640 MB on disk",
    });
    expect(versionLine({ archive: "a", archiveBytes: 90 * MB, unpackedBytes: 150 * MB }).text).toBe(
      "90 MB to download, 150 MB on disk",
    );
  });

  it("lists the offered version and the installed one on the row", () => {
    const [part] = row(
      rowsFor([full("search", { installed: "rag-q4-v3.tar.gz", offered: [offer("rag-q4-v3.tar.gz", 120, 310)] })]),
      "search",
    ).parts;
    expect(part.installed).toBe("rag-q4-v3.tar.gz");
    expect(part.versions.map((v) => v.text)).toEqual(["120 MB to download, 310 MB on disk"]);
  });
});

describe("localModelRows", () => {
  // Spec change (2026-11-10): the embedder and reranker and the Mini LLM ship at q4 only (the
  // owner: "remove all, we will use only q4"), so speech has the one switch; the search row is
  // named for what it is (the owner: "we don't have any search model").
  it("lists the five models in order, the switch only on speech", () => {
    const rows = rowsFor([full("search"), full("language"), full("speech"), full("voice"), full("text")]);
    expect(rows.map((r) => r.id)).toEqual(["search", "language", "speech", "voice", "text"]);
    expect(rows.map((r) => r.name)).toEqual([
      "Memory embedder and reranker",
      "Mini LLM",
      "Speech to text",
      "Voice (text to speech)",
      "Text recognition (OCR)",
    ]);
    expect(rows.map((r) => r.choice?.model ?? null)).toEqual([null, null, "speech", null, null]);
    expect(row(rows, "speech").choice?.options.map((o) => o.value)).toEqual(["fast", "small", "both"]);
  });

  // The owner, 2026-11-15. Fails if the speech choice does not say that the project's own words help
  // only the Small model, or another row says it.
  it("says beside the speech choice that the project's words help only Small", () => {
    const rows = rowsFor([full("search"), full("speech"), full("voice")]);
    expect(row(rows, "speech").note).toContain("help only the Small model");
    expect(row(rows, "voice").note).toBeNull();
  });

  it("shows every state on its own row", () => {
    const rows = rowsFor([
      full("search", { download: download("downloading", { received_bytes: 50, total_bytes: 100 }) }),
      full("language", { download: download("queued") }),
      full("voice", { download: download("low_disk", { reason: "needs room" }) }),
      full("text", { download: download("failed", { reason: "offline" }) }),
    ]);
    expect(row(rows, "search").parts[0].state.text).toBe("Downloading 50%");
    expect(row(rows, "language").parts[0].state.kind).toBe("queued");
    expect(row(rows, "voice").parts[0].state.kind).toBe("waiting");
    expect(row(rows, "text").parts[0].state.text).toBe("Failed: offline");
  });

  it("leaves out the Mini LLM row when the engine does not offer it (a machine under 10 GB)", () => {
    const rows = rowsFor([full("search"), full("speech"), full("voice"), full("text")]);
    expect(rows.map((r) => r.id)).toEqual(["search", "speech", "voice", "text"]);
    expect(rows.some((r) => r.name === "Mini LLM")).toBe(false);
  });

  it("keeps the engine's own rows for a model it lists that the page does not know", () => {
    const rows = rowsFor([full("search"), full("extra", { label: "Another model" })]);
    expect(rows.at(-1)).toMatchObject({ id: "extra", name: "Another model", choice: null });
  });

  it("shows the rows before the engine has answered, as not reported, with the saved choice", () => {
    const rows = localModelRows(null, { speech: "both" });
    expect(rows.map((r) => r.id)).toEqual(["search", "language", "speech", "voice", "text"]);
    expect(row(rows, "search").choice).toBeNull();
    expect(row(rows, "speech").choice?.value).toBe("both");
    expect(row(rows, "voice").parts[0].state.kind).toBe("unknown");
  });

  it("works with an older engine that sends no choice, versions or restart flag", () => {
    const old = [
      { id: "search", label: "Search", download: download("ready") },
      { id: "speech", label: "Speech", download: download("ready") },
      { id: "voice", label: "Voice", download: download("ready") },
    ];
    const rows = rowsFor(old);
    expect(row(rows, "search").choice).toBeNull();
    expect(row(rows, "search").parts[0]).toMatchObject({ installed: "Installed", versions: [] });
    expect(row(rows, "speech").note).toMatch(/older/);
    expect(row(rows, "voice").note).toBeNull();
    expect(restartText(rows)).toBeNull();
    // The settings file still decides what the speech switch shows.
    expect(row(localModelRows(parseLocalModels({ models: old }), { speech: "small" }), "speech").choice?.value).toBe("small");
  });
});

describe("speech to text", () => {
  const speech = (extra: Record<string, unknown> = {}) => full("speech", { installed: "fast.archive", ...extra });
  const small = (extra: Record<string, unknown> = {}) =>
    full("speech-small", { download: download("none"), ...extra });

  it("is one row for the Fast and the Small model", () => {
    const rows = rowsFor([speech({ choice: "both" }), small({ choice: "both", download: download("downloading", { received_bytes: 1, total_bytes: 4 }) })]);
    const parts = row(rows, "speech").parts;
    expect(parts.map((p) => p.label)).toEqual(["Fast", "Small"]);
    expect(parts.map((p) => p.state.text)).toEqual(["Ready", "Downloading 25%"]);
    expect(rows.filter((r) => r.id.startsWith("speech"))).toHaveLength(1);
  });

  it("reads the choice from either speech id", () => {
    const fromFast = rowsFor([speech({ choice: "small" }), small({ choice: null })]);
    expect(row(fromFast, "speech").choice?.value).toBe("small");
    const fromSmall = rowsFor([speech({ choice: null }), small({ choice: "both" })]);
    expect(row(fromSmall, "speech").choice?.value).toBe("both");
    expect(row(rowsFor([speech(), small()]), "speech").choice?.value).toBe("fast");
  });

  it("shows only the model the choice wants, unless the other is installed", () => {
    const fastOnly = rowsFor([speech({ choice: "fast" }), small({ choice: "fast" })]);
    expect(row(fastOnly, "speech").parts.map((p) => p.label)).toEqual(["Fast"]);
    const smallOnly = rowsFor([speech({ choice: "small" }), small({ choice: "small", download: download("queued") })]);
    expect(row(smallOnly, "speech").parts.map((p) => p.label)).toEqual(["Fast", "Small"]);
  });

  it("names which speech ids a choice fetches", () => {
    expect(speechWanted("fast")).toEqual(["speech"]);
    expect(speechWanted("small")).toEqual(["speech-small"]);
    expect(speechWanted("both")).toEqual(["speech", "speech-small"]);
  });
});

describe("the choice a switch shows", () => {
  const engine = parseLocalModels({ models: [full("speech", { choice: "small" })] }).models;
  it("prefers what was saved, then what the engine runs on, then the default", () => {
    expect(chosenFor("speech", engine, { speech: "both" })).toBe("both");
    expect(chosenFor("speech", engine, null)).toBe("small");
    expect(chosenFor("speech", [], null)).toBe("fast");
  });
});

// Spec change (2026-11-10, q4 only): a replacement is a newer pack (or the q4 over a q8 an older
// engine installed), said as "the new version", never as a precision.
describe("a replacement being fetched, and a model of the owner's own", () => {
  const offered = [offer("mini-q4-v2.tar.gz", 120, 310)];

  it("shows switching with its percent while the model in place still reads ready", () => {
    const rows = rowsFor([
      full("language", {
        installed: "mini-q8-v2.tar.gz",
        offered,
        switching: { download: download("downloading", { received_bytes: 48 * MB, total_bytes: 120 * MB }) },
      }),
    ]);
    const [part] = row(rows, "language").parts;
    expect(part.state).toMatchObject({ kind: "downloading", text: "Switching to the new version: 40%", percent: 40 });
    // What is in place is still said to be in place.
    expect(part.installed).toBe("mini-q8-v2.tar.gz");
  });

  it("says a queued replacement in a line", () => {
    const rows = rowsFor([full("language", { installed: "mini-q4-v1.tar.gz", offered, switching: { download: download("queued") } })]);
    expect(row(rows, "language").parts[0].state.text).toBe("Switching to the new version: Queued");
  });

  it("says what a replacement is waiting for or failed on, in the engine's words", () => {
    const failed = rowsFor([full("search", { installed: "rag-q4-v2.tar.gz", offered, switching: { download: download("failed", { reason: "offline" }) } })]);
    expect(row(failed, "search").parts[0].state).toMatchObject({ kind: "failed", text: "Switching to the new version: Failed: offline" });
  });

  it("is not shown once the replacement is in place or when there is none", () => {
    for (const switching of [null, undefined, { download: download("ready") }, { download: download("none") }, {}]) {
      const rows = rowsFor([full("search", { installed: "rag-q4-v3.tar.gz", offered, switching })]);
      expect(row(rows, "search").parts[0].state.text).toBe("Ready");
    }
  });

  it("keeps polling while a replacement is fetched, though the model in place is ready", () => {
    const body = (state: string) => parseLocalModels({ models: [full("search", { switching: { download: download(state) } })] });
    expect(anythingUnderWay(body("downloading"))).toBe(true);
    expect(anythingUnderWay(body("failed"))).toBe(false);
  });

  it("calls a whole model of the owner's own custom, not a version", () => {
    const [part] = row(rowsFor([full("search", { installed: "custom" })]), "search").parts;
    expect(part.installed).toBe("Custom (your own model)");
    expect(part.state.text).toBe("Ready");
  });
});

describe("restart and polling", () => {
  // Spec change (2026-11-10): named for what it is (the owner: "we don't have any search model").
  it("asks for a restart of the embedder and reranker in the owner's words", () => {
    const rows = rowsFor([full("search", { restart_needed: true })]);
    expect(row(rows, "search").restartNeeded).toBe(true);
    expect(restartText(rows)).toBe("Restart the engine to use the new memory embedder and reranker");
  });

  it("attributes a restart flag given for the whole answer to the embedder and reranker", () => {
    const rows = localModelRows(parseLocalModels({ restart_needed: true, models: [full("search")] }), null);
    expect(restartText(rows)).toBe("Restart the engine to use the new memory embedder and reranker");
  });

  it("names every model that needs it, and says nothing when none does", () => {
    const rows = rowsFor([full("search", { restart_needed: true }), full("language", { restart_needed: true })]);
    expect(restartText(rows)).toBe("Restart the engine to use the new memory embedder and reranker and Mini LLM");
    expect(restartText(rowsFor([full("search")]))).toBeNull();
  });

  it("polls only while something is queued, downloading or being set up", () => {
    expect(anythingUnderWay(null)).toBe(false);
    expect(anythingUnderWay(parseLocalModels({ models: [full("search")] }))).toBe(false);
    expect(anythingUnderWay(parseLocalModels({ models: [full("search"), full("voice", { download: download("queued") })] }))).toBe(true);
    expect(anythingUnderWay(parseLocalModels({ models: [full("voice", { download: download("failed") })] }))).toBe(false);
  });
});
