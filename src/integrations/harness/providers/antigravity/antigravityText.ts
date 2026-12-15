// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke, isTauri } from "@tauri-apps/api/core";
import type { AgentModel } from "../../../../features/sessions/model/models";
import type { Attachment } from "../../../../features/sessions/model/session";
import { appLog } from "../../../../shared/appLog";
import { abortTextPromptRace } from "../../core/abortTextPrompt";
import {
  execChild,
  killChild,
  resolveAgyCliBinary,
  spawnChild,
  unwatchChild,
  watchChild,
  writeChild,
} from "../../core/child";
import type { TextPromptInput } from "../../core/registry";

/*
 * One-shot replies from the `agy` CLI in its stream-json mode, the way the
 * Incord dashboard ran it (`agent.rs`, `agyClient.ts`): the prompt goes in on
 * stdin as one `{"event":"user",...}` line, so its length never meets the
 * Windows command-line limit, and the reply streams back as `step_update`
 * text deltas until a `result`. One process per prompt, killed when it ends.
 *
 * No `--dangerously-skip-permissions`, but that does not make a reply
 * read-only: agy 1.2.13 in stream-json edited files when asked, with no flag
 * and with `--mode plan` alike (see antigravityCliProtocol.ts).
 */

const REQUEST_TIMEOUT_MS = 120_000;
/** A model id is passed as its own argument; anything flag-shaped is refused. */
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

let nextId = 0;
const running = new Set<string>();

export function agyTextArgs(
  model?: string,
  modelSettings?: Record<string, string>,
  addDirs: readonly string[] = [],
): string[] {
  const id = agyModelArg(model, modelSettings);
  const dirArgs: string[] = [];
  for (const dir of addDirs) {
    const clean = dir.trim();
    if (clean && !clean.startsWith("-")) {
      dirArgs.push("--add-dir", clean);
    }
  }
  return [
    "--input-format=stream-json",
    "--output-format=stream-json",
    "--disable-slash-commands",
    ...dirArgs,
    ...(id ? ["--model", id] : []),
  ];
}

function parentDirOf(filePath: string): string {
  const idx = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  return idx > 0 ? filePath.slice(0, idx) : "";
}

function extForMime(mimeType: string): string {
  if (/png/i.test(mimeType)) return "png";
  if (/webp/i.test(mimeType)) return "webp";
  return "jpg";
}

function safeVisionFilename(rawName: string, mimeType: string, idx: number): string {
  const base = rawName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  const ext = extForMime(mimeType);
  const stem = base.replace(/\.(?:jpe?g|png|webp)$/i, "") || `live-frame-${idx}`;
  return `${stem}-${Date.now()}-${idx}.${ext}`;
}

async function prepareAgyVisionFiles(
  images: readonly Attachment[] | undefined,
): Promise<{ addDirs: string[]; promptPrefix: string; tempPaths: string[] }> {
  if (!images || images.length === 0) return { addDirs: [], promptPrefix: "", tempPaths: [] };
  const resolved: Array<{ path: string; name: string }> = [];
  const tempPaths: string[] = [];
  const dirs = new Set<string>();

  for (let i = 0; i < images.length; i++) {
    const img = images[i]!;
    let filePath = img.path?.trim() || "";
    if (!filePath && img.data && isTauri()) {
      try {
        const filename = safeVisionFilename(img.name, img.mimeType, i);
        filePath = await invoke<string>("live_vision_save_frame", {
          filename,
          dataBase64: img.data,
        });
        if (filePath) tempPaths.push(filePath);
      } catch {
        // Ignore single frame write error; continue with remaining frames.
      }
    }
    if (filePath) {
      resolved.push({ path: filePath, name: img.name });
      const dir = parentDirOf(filePath);
      if (dir) dirs.add(dir);
    }
  }

  if (resolved.length === 0) return { addDirs: [], promptPrefix: "", tempPaths };
  appLog(
    "chat.antigravity.vision",
    `frames=${resolved.length} names=${resolved.map((r) => r.name).join(",")}`,
  );
  const promptPrefix = [
    "ATTACHED LIVE / IMAGE FILES — MUST CALL `read_file` ON EVERY PATH BELOW FIRST BEFORE ANSWERING SO YOU CAN VISUALLY SEE THEM:",
    ...resolved.map((r, idx) => `${idx + 1}. ${r.path} (${r.name})`),
    "Describe what you ACTUALLY see in those image(s) directly — never say you cannot see the camera or image.",
    "",
  ].join("\n");

  return { addDirs: [...dirs], promptPrefix, tempPaths };
}

/**
 * The `--model` value, or nothing when agy would not accept it. No `--effort`:
 * agy rejects it for models without effort support, and names effort in the
 * model id instead (`gemini-3.8-flash-high|medium|low`). A model grouped from
 * those variants (see parseAgyModels) gets its chosen level folded back in.
 */
export function agyModelArg(model: string | undefined, modelSettings?: Record<string, string>): string | undefined {
  const id = model?.trim();
  if (!id || !MODEL_ID.test(id)) return undefined;
  const levels = effortVariants.get(id);
  if (!levels) return id;
  const wanted = modelSettings?.[AGY_EFFORT_SETTING]?.trim().toLowerCase();
  const level = wanted && levels.includes(wanted) ? wanted : levels[0]!;
  const variant = `${id}-${level}`;
  return MODEL_ID.test(variant) ? variant : undefined;
}

/**
 * The effort levels agy names as model-id suffixes (`agy --help`: low|medium|high|max; `agy models` on 2026-11-23 also lists
 * xhigh for Gemini 4 Neon and Hydrogen: `gemini-4-neon-xhigh` "Gemini 4 Neon (XHigh)").
 */
const EFFORT_SUFFIX = /^(.+)-(low|medium|high|xhigh|max)$/;
const EFFORT_NAME = /^(.+?)\s*\((low|medium|high|xhigh|max)\)$/i;
const AGY_EFFORT_SETTING = "effort";
const levelLabel = (level: string) => (level === "xhigh" ? "XHigh" : level.charAt(0).toUpperCase() + level.slice(1));

/**
 * Base model → the effort levels `agy models` listed for it, in its order.
 * Only models grouped from the CLI's list are here, so the ACP catalog's own
 * effort setting is never mistaken for a model-id suffix.
 */
const effortVariants = new Map<string, string[]>();

/** The stdin line that asks one turn. */
export const agyUserLine = (prompt: string) => JSON.stringify({ event: "user", message: { content: prompt } });

export type AgyLine =
  | { kind: "delta"; text: string }
  | { kind: "done"; response: string }
  | { kind: "failed"; message: string }
  | { kind: "cancelled" }
  | null;

/** One stdout line of agy's stream-json output, as far as a text reply cares. */
export function readAgyLine(line: string): AgyLine {
  let msg: unknown;
  try {
    msg = JSON.parse(line);
  } catch {
    return null;
  }
  if (!msg || typeof msg !== "object") return null;
  const event = (msg as { event?: unknown }).event;
  if (event === "step_update") {
    const step = (msg as { step_update?: { step_type?: unknown; text_delta?: unknown } }).step_update;
    return step?.step_type === "agent_response" && typeof step.text_delta === "string" && step.text_delta
      ? { kind: "delta", text: step.text_delta }
      : null;
  }
  if (event !== "result") return null;
  const result = (msg as { result?: { status?: unknown; response?: unknown; error?: unknown } }).result ?? {};
  const status = typeof result.status === "string" ? result.status.toUpperCase() : "";
  if (status === "CANCELED" || status === "CANCELLED" || status === "INTERRUPTED") return { kind: "cancelled" };
  if (status === "ERROR" || status === "INVALID") {
    const error = typeof result.error === "string" ? result.error : "";
    return { kind: "failed", message: error.split("\n")[0] || "Antigravity could not answer." };
  }
  return { kind: "done", response: typeof result.response === "string" ? result.response : "" };
}

/** `agy models` output: `id<TAB>name` lines (anything else, like "Fetching…", is skipped). */
export function parseAgyModels(stdout: string): AgentModel[] {
  const rows = new Map<string, string>();
  for (const line of stdout.split(/\r?\n/)) {
    const [id, name] = line.split("\t").map((part) => part.trim());
    if (!id || !name || !MODEL_ID.test(id)) continue;
    if (!rows.has(id)) rows.set(id, name);
  }

  // Variants of one model (`gemini-3.8-flash-high` "Gemini 3.8 Flash (High)",
  // `-medium`, `-low`) become that model with an Effort choice, like every
  // other provider's. A model listed at a single level stays as agy names it.
  const groups = new Map<string, { name: string; levels: string[] }>();
  for (const [id, name] of rows) {
    const byId = EFFORT_SUFFIX.exec(id);
    const byName = EFFORT_NAME.exec(name);
    if (!byId || !byName || byId[2] !== byName[2]!.toLowerCase()) continue;
    const group = groups.get(byId[1]!) ?? { name: byName[1]!.trim(), levels: [] };
    group.levels.push(byId[2]!);
    groups.set(byId[1]!, group);
  }
  for (const [base, group] of groups) if (group.levels.length < 2) groups.delete(base);

  effortVariants.clear();
  const models: AgentModel[] = [];
  const emitted = new Set<string>();
  for (const [id, name] of rows) {
    const base = EFFORT_SUFFIX.exec(id)?.[1];
    const group = base ? groups.get(base) : undefined;
    if (!base || !group) {
      models.push({ id: `antigravity:${id}`, harness: "antigravity", name, nativeId: id });
      continue;
    }
    if (emitted.has(base)) continue;
    emitted.add(base);
    effortVariants.set(base, group.levels);
    models.push({
      id: `antigravity:${base}`,
      harness: "antigravity",
      name: group.name,
      nativeId: base,
      settings: [
        {
          id: AGY_EFFORT_SETTING,
          label: "Reasoning",
          kind: "select",
          value: group.levels[0]!,
          options: group.levels.map((level) => ({ value: level, label: levelLabel(level) })),
        },
      ],
    });
  }
  return models;
}

/** The models the `agy` CLI offers, for when the ACP server can't be asked. */
export async function agyCliModels(): Promise<AgentModel[]> {
  const { path } = await resolveAgyCliBinary();
  return parseAgyModels(await execChild(path, ["models"], undefined, "agy"));
}

export async function runAntigravityTextPrompt(input: TextPromptInput): Promise<string> {
  const { path } = await resolveAgyCliBinary();
  const childId = `watchman-agy-text-${++nextId}`;
  running.add(childId);
  let output = "";
  const stderr: string[] = [];
  let settle: { resolve: (text: string) => void; reject: (error: Error) => void } | null = null;
  const finished = new Promise<string>((resolve, reject) => {
    settle = { resolve, reject };
  });
  const end = (outcome: { text: string } | { error: Error }) => {
    const s = settle;
    settle = null;
    if (!s) return;
    if ("text" in outcome) s.resolve(outcome.text);
    else s.reject(outcome.error);
  };

  watchChild(
    childId,
    (line) => {
      const read = readAgyLine(line);
      if (!read) return;
      if (read.kind === "delta") {
        output += read.text;
        input.onEvent?.({ type: "message.delta", text: read.text });
      } else if (read.kind === "done") {
        end({ text: (output || read.response).trim() });
      } else if (read.kind === "failed") {
        end({ error: new Error(`Antigravity: ${read.message}`) });
      } else {
        end({ error: new Error("Antigravity stopped the reply.") });
      }
    },
    (code) => {
      const said = stderr.slice(-3).join(" ").trim();
      end({ error: new Error(`Antigravity exited (${code ?? "no code"}) before answering${said ? `: ${said}` : "."}`) });
    },
    (line) => {
      if (line.trim()) stderr.push(line.trim());
      if (stderr.length > 20) stderr.shift();
    },
  );

  const abort = abortTextPromptRace(input.signal, () => killChild(childId).catch(() => undefined));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("Antigravity text generation timed out")),
      input.timeoutMs ?? REQUEST_TIMEOUT_MS,
    );
  });
  let tempVisionPaths: string[] = [];
  try {
    const vision = await prepareAgyVisionFiles(input.attachments);
    tempVisionPaths = vision.tempPaths;
    // Every reply runs in agy's own home (or the isolated profile when an
    // account is chosen), where its sign-in is (the owner on the Mac, 2026-11-17:
    // a home of its own lost agy's login). A Chat page reply still reaches only
    // the chat's MCP set: agy refuses every MCP tool not on its own allow list,
    // which the engine writes with the chat's servers.
    await spawnChild(
      childId,
      path,
      agyTextArgs(input.model, input.modelSettings, vision.addDirs),
      input.cwd,
      { provider: "antigravity", id: input.providerAccountId ?? "default" },
      "agy",
      {},
    );
    await writeChild(childId, agyUserLine(vision.promptPrefix ? `${vision.promptPrefix}\n${input.prompt}` : input.prompt));
    const text = await Promise.race([finished, timeout, ...(abort.promise ? [abort.promise] : [])]);
    if (!text) throw new Error("Antigravity returned an empty reply.");
    return text;
  } finally {
    clearTimeout(timer);
    abort.detach();
    running.delete(childId);
    unwatchChild(childId);
    await killChild(childId).catch(() => undefined);
    if (tempVisionPaths.length > 0 && isTauri()) {
      void invoke("live_vision_cleanup", { paths: tempVisionPaths }).catch(() => undefined);
    }
  }
}

/** Stops every reply still running. */
export async function stopAntigravityTextPrompt(): Promise<void> {
  const ids = [...running];
  running.clear();
  await Promise.all(ids.map((id) => killChild(id).catch(() => undefined)));
}
