// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type {
  AgentModel,
  ModelSetting,
  ModelSettingChoice,
} from "../../../../features/sessions/model/models";
import { HARNESS_TITLE, type HarnessId, type RuntimeMode } from "../../../../features/sessions/model/session";
import { shortHeading } from "../../../../features/settings/model/apiSources";
import { expandHomeCwd } from "../../../../shared/lib/paths";
import { eventsFromAcpUpdate } from "../grok/grokProtocol";

/** incode's ACP modes, one to one with its `-p/--permission-mode` values. */
export type IncodePermissionMode =
  | "read-only"
  | "workspace-write"
  | "danger-full-access"
  | "prompt";

/** One choice of an incode select, with the heading it is listed under when incode groups them. */
export type IncodeChoice = ModelSettingChoice & { group?: string };

/** One select that incode advertises in `configOptions`. */
export type IncodeConfigOption = {
  id: string;
  currentValue: string;
  values: IncodeChoice[];
};

/** The agent picker's id in incode's `configOptions`. */
export const INCODE_AGENT_OPTION = "agent";
/** The role picker's id: which kind of work a turn is, which routes its model. */
export const INCODE_ROLE_OPTION = "role";
/**
 * The model picker's id (incode `acp_agent/config.rs` `MODEL`): the exact model the picked agent runs, over the
 * role's. Any id that agent's CLI takes; `default` hands the choice back to the role.
 */
export const INCODE_MODEL_OPTION = "model";
export const INCODE_DEFAULT_MODEL = "default";
/**
 * The effort picker's id (incode `acp_agent/config.rs` `EFFORT`): low to max, each agent's tool given it its own way;
 * `default` is the agent's own. The same id as every CLI's effort setting, so the composer's effort control shows it.
 */
export const INCODE_EFFORT_OPTION = "effort";
export const INCODE_DEFAULT_EFFORT = "default";

/** One of incode's selects as a model setting, its value the current one when offered, else the first. */
function selectSetting(option: IncodeConfigOption, label: string, description: string): ModelSetting {
  return {
    id: option.id,
    label,
    kind: "select",
    value: option.values.some((v) => v.value === option.currentValue) ? option.currentValue : option.values[0].value,
    options: option.values,
    description,
  };
}

/**
 * The settings incode's pickers give a model entry: the Role on an agent's one-line entry (its model routed by the
 * role), and the Effort on every entry (the owner, 2026-11-27: Incode's models had no high/low while every CLI's had).
 */
function incodeSettings(options: IncodeConfigOption[]): { routed: ModelSetting[]; pinned: ModelSetting[] } {
  const role = options.find((option) => option.id === INCODE_ROLE_OPTION);
  const effort = options.find((option) => option.id === INCODE_EFFORT_OPTION);
  const effortSetting =
    effort && effort.values.length > 0
      ? [selectSetting(effort, "Effort", "How hard the model thinks; incode passes it the way the agent takes it.")]
      : [];
  const roleSetting =
    role && role.values.length > 0
      ? [selectSetting(role, "Role", "Which kind of work the turn is; incode routes the model by it.")]
      : [];
  return { routed: [...roleSetting, ...effortSetting], pinned: effortSetting };
}

/**
 * incode's catalogue ids for the agent CLIs Watchman also runs on their own, and which of Watchman's harnesses
 * holds that CLI's model list (the owner, 2026-11-26: picking Incode lists all three providers' models, not just
 * their names). An agent not here (an API route in incode's admin.json) is listed as itself, its model decided
 * by incode's role.
 */
export const INCODE_AGENT_HARNESS: Readonly<Record<string, HarnessId>> = {
  "claude-code": "claude",
  codex: "codex",
  antigravity: "antigravity",
};

/** Between the incode agent and the model in an Incode entry's native id: `claude-code::claude-opus-5-5`. */
const AGENT_MODEL_SEPARATOR = "::";

/** One model of an agent CLI, as Watchman lists it for that CLI: its name and the id its CLI launches. */
export type CliModel = { name: string; launchId: string; contextWindow?: number; group?: string };


/** The incode agent and pinned model an Incode entry's native id names (no model: the role decides). */
export function incodeAgentAndModel(nativeId: string): { agent: string; model?: string } {
  const at = nativeId.indexOf(AGENT_MODEL_SEPARATOR);
  if (at < 0) return { agent: nativeId };
  const model = nativeId.slice(at + AGENT_MODEL_SEPARATOR.length).trim();
  return { agent: nativeId.slice(0, at), ...(model ? { model } : {}) };
}

/**
 * Map a Watchman turn to incode's permission mode. `--acp` offers only these
 * three, and `workspace-write` is incode's own default, so a planning turn
 * must ask for `read-only` explicitly.
 */
export function incodePermissionMode(
  runtimeMode: RuntimeMode,
  planning = false,
): IncodePermissionMode {
  if (planning) return "read-only";
  if (runtimeMode === "full-access") return "danger-full-access";
  return "workspace-write";
}

export function incodeSpawnArgs(mode: IncodePermissionMode): string[] {
  return ["--acp", "-p", mode];
}

export function incodeSessionId(result: unknown): string | undefined {
  const rec = asRecord(result);
  const id = rec?.sessionId ?? rec?.session_id;
  return typeof id === "string" && id.trim() ? id.trim() : undefined;
}

/** `modes.currentModeId` from session/new or session/load. */
export function incodeCurrentModeId(result: unknown): string | undefined {
  const modes = asRecord(asRecord(result)?.modes);
  const value = modes?.currentModeId;
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** One select choice, `{ value, name }`, under the heading `group` when it was listed in one. */
function readIncodeChoice(option: unknown, group?: string): IncodeChoice[] {
  const choice = asRecord(option);
  const value = typeof choice?.value === "string" ? choice.value.trim() : "";
  if (!value) return [];
  const name = typeof choice?.name === "string" ? choice.name.trim() : "";
  return [{ value, label: name || value, ...(group ? { group } : {}) }];
}

/**
 * The selects in a `configOptions` array; anything unreadable is skipped. A select's options are a flat list or, as
 * incode sends its agents (the owner, 2026-11-26: CLI and API models titled apart), groups `{ group, name, options }`,
 * each choice keeping its group's name as its heading.
 */
export function readIncodeConfigOptions(raw: unknown): IncodeConfigOption[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const rec = asRecord(item);
    const id = typeof rec?.id === "string" ? rec.id.trim() : "";
    if (!rec || !id) return [];
    const values = Array.isArray(rec.options)
      ? rec.options.flatMap((option): IncodeChoice[] => {
          const group = asRecord(option);
          if (group && Array.isArray(group.options)) {
            const heading = typeof group.name === "string" ? group.name.trim() : "";
            return group.options.flatMap((inner) => readIncodeChoice(inner, heading || undefined));
          }
          return readIncodeChoice(option);
        })
      : [];
    return [
      {
        id,
        currentValue:
          typeof rec.currentValue === "string" ? rec.currentValue : "",
        values,
      },
    ];
  });
}

/**
 * Incode's catalog. For an agent CLI Watchman also runs (`INCODE_AGENT_HARNESS`), one entry per model that CLI
 * offers (`cliModels`: Watchman's own list for it), named "Claude Code · Opus 5.5" and grouped by the agent, so
 * picking one pins that model in incode (needs incode's `model` option; an incode without it gets the agent alone).
 * An API agent likewise lists every model its service offers (`apiModels`: the engine's list for it, the owner,
 * 2026-11-27), its free ones under their own heading; one whose list is not read yet is one entry, its model routed by
 * the role picker. The agent incode opened on comes first, since setHarnessModels defaults a generic catalog to its
 * first entry. Called by `incodeCatalog.ts`.
 */
function modelsForIncodeChoice(
  choice: IncodeConfigOption["values"][number],
  pins: boolean,
  cliModels: (harness: HarnessId) => CliModel[],
  apiModels: (agent: string) => CliModel[],
  settings: ReturnType<typeof incodeSettings>["routed"],
  pinnedSettings: ReturnType<typeof incodeSettings>["pinned"],
): AgentModel[] {
  const harness = INCODE_AGENT_HARNESS[choice.value];
  const own = !pins ? [] : harness ? cliModels(harness) : apiModels(choice.value);
  const heading = harness ? HARNESS_TITLE[harness] : choice.group ? shortHeading(choice.group) : undefined;
  const provider = heading ? { id: `incode-group:${heading.toLowerCase()}`, name: heading } : undefined;
  if (own.length === 0) {
    return [
      {
        id: `incode:${choice.value}`,
        harness: "incode",
        name: choice.label,
        nativeId: choice.value,
        ...(provider ? { provider } : {}),
        ...(settings.length > 0 ? { settings } : {}),
      },
    ];
  }
  const launched = new Set<string>();
  const built: AgentModel[] = [];
  for (const model of own) {
    if (!model.launchId || launched.has(model.launchId)) continue;
    launched.add(model.launchId);
    const nativeId = `${choice.value}${AGENT_MODEL_SEPARATOR}${model.launchId}`;
    const under = model.group ? { id: `incode-group:${model.group.toLowerCase()}`, name: model.group } : provider;
    built.push({
      id: `incode:${nativeId}`,
      harness: "incode",
      name: model.name,
      nativeId,
      ...(under ? { provider: under } : {}),
      ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
      ...(pinnedSettings.length > 0 ? { settings: pinnedSettings } : {}),
    });
  }
  return built;
}

export function modelsFromIncodeSession(
  result: unknown,
  cliModels: (harness: HarnessId) => CliModel[] = () => [],
  apiModels: (agent: string) => CliModel[] = () => [],
): AgentModel[] {
  const options = readIncodeConfigOptions(asRecord(result)?.configOptions);
  const agent = options.find((option) => option.id === INCODE_AGENT_OPTION);
  if (!agent || agent.values.length === 0) return [];
  const pins = options.some((option) => option.id === INCODE_MODEL_OPTION);
  const { routed: settings, pinned: pinnedSettings } = incodeSettings(options);

  const seen = new Set<string>();
  const models: AgentModel[] = [];
  for (const choice of agent.values) {
    if (seen.has(choice.value)) continue;
    seen.add(choice.value);
    models.push(...modelsForIncodeChoice(choice, pins, cliModels, apiModels, settings, pinnedSettings));
  }
  const isOpening = (m: AgentModel) =>
    m.nativeId !== undefined && incodeAgentAndModel(m.nativeId).agent === agent.currentValue;
  const index = models.findIndex(isOpening);
  if (index > 0) {
    // Every entry of the opening agent moves to the front together, in its own order.
    const opening = models.filter(isOpening);
    const rest = models.filter((m) => !opening.includes(m));
    return [...opening, ...rest];
  }
  return models;
}

/**
 * THE AGENT THAT ANSWERED (the owner, 2026-11-27: after a fallback the chat box kept showing the model that failed).
 * After a turn incode reports its pickers with the agent actually serving (a standby that took over, incord-code
 * `acp_agent/config.rs` `report`). The catalog entry to show for it: the one the session already shows when its agent
 * is that one, else that agent's first entry in `catalog` (its first model under its heading); null when the serving
 * agent did not change or the catalog has none for it. Pure.
 */
export function servedEntry(
  before: IncodeConfigOption[],
  after: IncodeConfigOption[],
  current: string | undefined,
  catalog: readonly AgentModel[],
): string | null {
  const valueOf = (options: IncodeConfigOption[], id: string) =>
    options.find((o) => o.id === id)?.currentValue?.trim() || "";
  const was = valueOf(before, INCODE_AGENT_OPTION);
  const now = valueOf(after, INCODE_AGENT_OPTION);
  if (!now || now === was) return null;
  const modelNow = valueOf(after, INCODE_MODEL_OPTION);
  const entryParts = (id: string | undefined) => {
    const native =
      catalog.find((m) => m.id === id)?.nativeId ??
      (id?.startsWith("incode:") ? id.slice("incode:".length) : id);
    return native ? incodeAgentAndModel(native) : { agent: "" };
  };
  if (current) {
    const cur = entryParts(current);
    if (
      cur.agent === now &&
      (!modelNow || modelNow === INCODE_DEFAULT_MODEL || !cur.model || cur.model === modelNow)
    ) {
      return null;
    }
  }
  if (modelNow && modelNow !== INCODE_DEFAULT_MODEL) {
    const exact = catalog.find((m) => {
      if (!m.nativeId) return false;
      const parts = incodeAgentAndModel(m.nativeId);
      return parts.agent === now && parts.model === modelNow;
    });
    return exact ? exact.id : `incode:${now}::${modelNow}`;
  }
  const first = catalog.find(
    (m) => m.nativeId !== undefined && incodeAgentAndModel(m.nativeId).agent === now,
  );
  return first ? first.id : null;
}

/**
 * The `session/set_config_option` calls needed to reach the wanted agent, role and model. The agent and role are
 * sent only as one of their advertised values; the model is any id the agent's CLI takes (incode checks its form),
 * `default` when none is pinned, and only when incode offers the option. One already current is skipped. The agent
 * goes first, so the pinned model applies to it.
 */
export function incodeConfigChanges(
  options: IncodeConfigOption[],
  wanted: { agent?: string; role?: string; model?: string; effort?: string },
): { configId: string; value: string }[] {
  const changes: { configId: string; value: string }[] = [];
  const pairs: [string, string | undefined][] = [
    [INCODE_AGENT_OPTION, wanted.agent],
    [INCODE_ROLE_OPTION, wanted.role],
  ];
  for (const [configId, raw] of pairs) {
    const value = raw?.trim();
    if (!value || value === "default") continue;
    const option = options.find((item) => item.id === configId);
    if (!option || option.currentValue === value) continue;
    if (!option.values.some((choice) => choice.value === value)) continue;
    changes.push({ configId, value });
  }
  const model = options.find((item) => item.id === INCODE_MODEL_OPTION);
  if (model) {
    const value = wanted.model?.trim() || INCODE_DEFAULT_MODEL;
    if (model.currentValue !== value) changes.push({ configId: INCODE_MODEL_OPTION, value });
  }
  // The effort, back to incode's `default` when none is picked, as the model goes back to the role's.
  const effort = options.find((item) => item.id === INCODE_EFFORT_OPTION);
  if (effort) {
    const value = wanted.effort?.trim().toLowerCase() || INCODE_DEFAULT_EFFORT;
    if (effort.currentValue !== value && effort.values.some((choice) => choice.value === value)) {
      changes.push({ configId: INCODE_EFFORT_OPTION, value });
    }
  }
  return changes;
}

/** The reply text a `session/update` carries, or "" for anything else. */
export function incodeReplyText(params: unknown): string {
  return eventsFromAcpUpdate(params)
    .map((event) => (event.type === "message.delta" ? event.text : ""))
    .join("");
}

/**
 * The answer that refuses a `session/request_permission`: its reject option
 * when it offers one, otherwise a cancelled outcome.
 */
export function incodeDenyPermission(params: unknown): {
  outcome: { outcome: "selected"; optionId: string } | { outcome: "cancelled" };
} {
  const options = asRecord(params)?.options;
  const reject = Array.isArray(options)
    ? options.map(asRecord).find((option) => {
        const kind = typeof option?.kind === "string" ? option.kind : "";
        return kind.startsWith("reject") && typeof option?.optionId === "string";
      })
    : undefined;
  return reject
    ? { outcome: { outcome: "selected", optionId: String(reject.optionId) } }
    : { outcome: { outcome: "cancelled" } };
}

/**
 * Safe tool prefixes & names allowed automatically when Watchman Assistant drives
 * an API or CLI model through `incode --acp -p prompt`: web search/fetch, file/doc
 * inspection, memory/recall, and pooled engine plugins (`personal.*`, `whiteboard.*`,
 * `inbrowse.*`, `trendkia.*`). Shell execution, file edits, git writes, and acting
 * desktop automation remain strictly denied.
 */
const ASSISTANT_SAFE_TOOLS = new Set([
  "Read",
  "LS",
  "Glob",
  "Grep",
  "Outline",
  "Skill",
  "WebSearch",
  "WebFetch",
  "Screenshot",
  "TodoWrite",
  "PluginTools",
  "remember",
  "forget",
  "recall_index",
  "recall_get",
  "recall_timeline",
  "search_knowledge",
  "brief_read",
]);

const ASSISTANT_SAFE_PLUGIN_PREFIXES = [
  "personal.",
  "whiteboard.",
  "inbrowse.",
  "trendkia.",
  "studio.",
];

/**
 * Whether Incode's advertised ACP `configOptions` actually includes `agent`.
 * Prevents `runIncodeAssistantPrompt` from silently falling back to Incode's default
 * CLI when the user picked a Global Key Pool or newly added API provider (e.g. `gemini`,
 * `fal`, `runware`, `atlascloud`, or a future custom API provider) that lives in Inmem.
 */
export function incodeSupportsAgent(
  options: readonly IncodeConfigOption[],
  agent: string | undefined,
): boolean {
  const wanted = agent?.trim();
  if (!wanted) return true;
  const agentOpt = options.find((o) => o.id === INCODE_AGENT_OPTION);
  if (!agentOpt) return false;
  return agentOpt.values.some((v) => v.value === wanted);
}

function extractToolNameFromTitle(title: string): string {
  const first = title.trim().split(/[\s—–-]+/, 1)[0] ?? "";
  return first.trim();
}

/**
 * Permission decider for Watchman Assistant turns running over `incode --acp -p prompt`:
 * auto-approves safe read/web/memory/personal/whiteboard/inbrowse tools and rejects
 * everything destructive (`Bash`, `Write`, `Edit`, `ApplyPatch`, `Agent`, unknown plugins).
 */
export function incodeAssistantPermission(params: unknown): {
  outcome: { outcome: "selected"; optionId: string } | { outcome: "cancelled" };
} {
  const rec = asRecord(params);
  const toolCall = asRecord(rec?.toolCall ?? rec?.tool_call);
  const title = typeof toolCall?.title === "string" ? toolCall.title : "";
  const rawInput = asRecord(toolCall?.rawInput ?? toolCall?.raw_input);
  const toolName = extractToolNameFromTitle(title);

  let allowed = ASSISTANT_SAFE_TOOLS.has(toolName);
  if (!allowed && toolName === "PluginCall") {
    const pluginTool =
      typeof rawInput?.tool === "string"
        ? rawInput.tool.trim().toLowerCase()
        : typeof rawInput?.name === "string"
          ? rawInput.name.trim().toLowerCase()
          : "";
    allowed = ASSISTANT_SAFE_PLUGIN_PREFIXES.some((prefix) => pluginTool.startsWith(prefix));
  }

  if (!allowed) return incodeDenyPermission(params);

  const options = rec?.options;
  const allowOpt = Array.isArray(options)
    ? options.map(asRecord).find((option) => {
        const kind = typeof option?.kind === "string" ? option.kind : "";
        return kind.startsWith("allow") && typeof option?.optionId === "string";
      })
    : undefined;
  return allowOpt
    ? { outcome: { outcome: "selected", optionId: String(allowOpt.optionId) } }
    : incodeDenyPermission(params);
}

/** `~` and `~/…` resolved against the home directory; incode needs an absolute cwd. */
export const expandIncodeCwd = expandHomeCwd;

export function incodeStartupError(error: unknown): Error {
  const detail = error instanceof Error ? error.message : String(error);
  if (/timed out/i.test(detail)) {
    return new Error(
      "Incord Code did not start in time. Check that `incode --acp` runs from a terminal.",
    );
  }
  return new Error(`Incord Code did not start. ${detail}`);
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
