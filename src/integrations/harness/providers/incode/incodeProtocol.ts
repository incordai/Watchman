import type {
  AgentModel,
  ModelSetting,
  ModelSettingChoice,
} from "../../../../features/sessions/model/models";
import type { RuntimeMode } from "../../../../features/sessions/model/session";
import { eventsFromAcpUpdate } from "../grok/grokProtocol";

/** incode's ACP modes, one to one with its `-p/--permission-mode` values. */
export type IncodePermissionMode =
  | "read-only"
  | "workspace-write"
  | "danger-full-access";

/** One select that incode advertises in `configOptions`. */
export type IncodeConfigOption = {
  id: string;
  currentValue: string;
  values: ModelSettingChoice[];
};

/** The agent picker's id in incode's `configOptions`. */
export const INCODE_AGENT_OPTION = "agent";
/** The role picker's id: which kind of work a turn is, which routes its model. */
export const INCODE_ROLE_OPTION = "role";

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

/** The selects in a `configOptions` array; anything unreadable is skipped. */
export function readIncodeConfigOptions(raw: unknown): IncodeConfigOption[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const rec = asRecord(item);
    const id = typeof rec?.id === "string" ? rec.id.trim() : "";
    if (!rec || !id) return [];
    const values = Array.isArray(rec.options)
      ? rec.options.flatMap((option): ModelSettingChoice[] => {
          const choice = asRecord(option);
          const value =
            typeof choice?.value === "string" ? choice.value.trim() : "";
          if (!value) return [];
          const name = typeof choice?.name === "string" ? choice.name.trim() : "";
          return [{ value, label: name || value }];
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
 * One catalog entry per agent incode can drive, with the role picker as a
 * per-model setting. The agent incode opened on comes first, since
 * setHarnessModels defaults a generic catalog to its first entry.
 */
export function modelsFromIncodeSession(result: unknown): AgentModel[] {
  const options = readIncodeConfigOptions(asRecord(result)?.configOptions);
  const agent = options.find((option) => option.id === INCODE_AGENT_OPTION);
  if (!agent || agent.values.length === 0) return [];
  const role = options.find((option) => option.id === INCODE_ROLE_OPTION);
  const settings: ModelSetting[] =
    role && role.values.length > 0
      ? [
          {
            id: INCODE_ROLE_OPTION,
            label: "Role",
            kind: "select",
            value: role.values.some((v) => v.value === role.currentValue)
              ? role.currentValue
              : role.values[0].value,
            options: role.values,
            description: "Which kind of work the turn is; incode routes the model by it.",
          },
        ]
      : [];

  const seen = new Set<string>();
  const models: AgentModel[] = [];
  for (const choice of agent.values) {
    if (seen.has(choice.value)) continue;
    seen.add(choice.value);
    models.push({
      id: `incode:${choice.value}`,
      harness: "incode",
      name: choice.label,
      nativeId: choice.value,
      ...(settings.length > 0 ? { settings } : {}),
    });
  }
  const index = models.findIndex((m) => m.nativeId === agent.currentValue);
  if (index > 0) models.unshift(...models.splice(index, 1));
  return models;
}

/**
 * The `session/set_config_option` calls needed to reach the wanted agent and
 * role. Only an advertised option, set to one of its advertised values, is
 * sent; one already current is skipped.
 */
export function incodeConfigChanges(
  options: IncodeConfigOption[],
  wanted: { agent?: string; role?: string },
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

/** `~` and `~/…` resolved against the home directory; incode needs an absolute cwd. */
export function expandIncodeCwd(cwd: string, home: string): string {
  const trimmed = cwd.trim();
  if (!trimmed || trimmed === "~") return home;
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    const separator = home.includes("\\") && !home.includes("/") ? "\\" : "/";
    return `${home.replace(/[\\/]+$/, "")}${separator}${trimmed.slice(2)}`;
  }
  return trimmed;
}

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
