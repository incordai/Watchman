import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  ExternalLink,
  FolderOpen,
  Globe,
  Pencil,
  RefreshCw,
} from "../../../shared/ui/icons";
import { Popover } from "../../../shared/ui/Popover";
import { SecondaryButton } from "../../../shared/ui/SecondaryButton";
import { HarnessIcon } from "../../sessions/ui/HarnessIcon";
import {
  getHarnessAvailabilitySnapshot,
  harnessUnavailableHint,
  isHarnessAvailable,
  probeHarnessAvailability,
  subscribeHarnessAvailability,
} from "../../../integrations/harness/core/availability";
import {
  inspectHarnessBinary,
  type HarnessBinaryInspection,
} from "../../../integrations/harness/core/child";
import {
  loadProviderBinaryPath,
  providerBinaryPathChangePending,
  saveProviderBinaryPath,
  type ConfigurableBinaryProvider,
} from "../../providers/model/providerBinaryPaths";
import { ProviderKeysSettings } from "../../providers/ui/ProviderKeysSettings";
import {
  compareSemver,
  MINIMUM_OPENCODE_VERSION,
  parseOpenCodeVersion,
} from "../../../integrations/harness/providers/opencode/opencodeProtocol";
import { refreshHarnessCatalogs } from "../../../integrations/harness/core/registry";
import {
  defaultModelId,
  firstEnabledHarness,
  getModelSnapshot,
  hasLiveCatalog,
  loadDefaultModels,
  loadHiddenPickerProviders,
  loadLastModelChoice,
  modelsFor,
  resolveModel,
  saveDefaultModel,
  saveLastModelChoice,
  savePickerProviderVisible,
  subscribeModels,
} from "../../sessions/model/models";
import { pathKey, projectKey, projectName } from "../../../shared/lib/paths";
import { revealPath } from "../../../platform/tauri/fs";
import { looksLikeProject, type RecentProject } from "../../projects/model/recents";
import { HARNESSES, HARNESS_TITLE, type HarnessId } from "../../sessions/model/session";
import {
  loadProjectProviderSettings,
  projectProvidersRevision,
  setProjectDefaultModel,
  setProjectDefaultProvider,
  setProjectProviderHidden,
  subscribeProjectProviders,
} from "../../sessions/model/projectProviders";
import {
  loadTabGroupColors,
  loadTabGroupCustomColors,
  loadTabGroupMascots,
  resolveTabGroupColor,
  resolveTabGroupLogo,
  resolveTabGroupMascot,
} from "../../workspace/model/tabGroups";
import { useTabGroupLogos } from "../../projects/hooks/useTabGroupLogos";
import { ProjectLogoIcon } from "../../projects/ui/ProjectLogoIcon";
import { ProjectMascot } from "../../projects/ui/ProjectMascot";
import { loadClaudeHooks, saveClaudeHooks } from "../model/settings";
import {
  fetchClaudeMod,
  setClaudeDelivery,
  switchWorked,
  type ClaudeDelivery,
  type ClaudeModStatus,
  type InstallStep,
} from "../../memory/model/claudeMod";
import { fetchProviders, setProviderHooks, type ProviderHooks } from "../../memory/model/providerHooks";
import { clearError, reasonText, reportError } from "../../notifications/model/errorNotices";
import { ConfirmDialog } from "../../team/ui/parts";
import {
  ProviderAccountsSettings,
  UsageDisplaySettings,
} from "./ProviderAccountsSettings";
import { Group, Row, Segmented, Select, Toggle } from "./settingsControls";

/**
 * Settings › Providers: accounts and usage (`ProviderAccountsSettings.tsx`),
 * then each agent CLI with its default model, picker switch and CLI path
 * (globally or per project), the provider keys, how each agent reaches Incord
 * (`ClaudeDeliverySetting`, through the engine: `memory/model/providerHooks.ts`
 * and `memory/model/claudeMod.ts`), and the Claude Code hooks switch. Shown by
 * `SettingsView.tsx` for the `providers` section.
 */

const GLOBAL_PROVIDER_SCOPE = "global";

function binaryInspectionError(
  provider: ConfigurableBinaryProvider,
  inspection: HarnessBinaryInspection,
): string | null {
  if (inspection.error) return inspection.error;
  if (provider === "codex" && !/^codex-cli\s+\d+\.\d+\.\d+/.test(inspection.version ?? "")) {
    return "Codex CLI returned an invalid version.";
  }
  if (provider === "opencode") {
    const version = parseOpenCodeVersion(inspection.version ?? "");
    if (!version) return "OpenCode CLI returned an invalid version.";
    if (compareSemver(version, MINIMUM_OPENCODE_VERSION) < 0) {
      return `OpenCode v${version} is too old. Upgrade to v${MINIMUM_OPENCODE_VERSION} or newer.`;
    }
  }
  return null;
}

function ProviderBinaryControl({
  provider,
}: {
  provider: ConfigurableBinaryProvider;
}) {
  const root = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const editInput = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(
    () => loadProviderBinaryPath(provider) ?? "",
  );
  const [overridden, setOverridden] = useState(() =>
    Boolean(loadProviderBinaryPath(provider)),
  );
  const [inspection, setInspection] = useState<
    HarnessBinaryInspection & { overridden: boolean }
  >();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revealError, setRevealError] = useState<string | null>(null);

  const inspect = useCallback(
    async (binaryPath?: string | null) => {
      setWorking(true);
      setInspection(undefined);
      setError(null);
      setRevealError(null);
      try {
        const next = await inspectHarnessBinary(provider, binaryPath);
        setInspection({
          ...next,
          overridden: Boolean(binaryPath?.trim()),
        });
        setError(binaryInspectionError(provider, next));
        return next;
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : String(cause);
        setError(message);
        return null;
      } finally {
        setWorking(false);
      }
    },
    [provider],
  );

  useEffect(() => {
    if (editing) editInput.current?.focus();
  }, [editing]);

  const dismiss = (restoreFocus = false) => {
    setOpen(false);
    setEditing(false);
    if (restoreFocus) queueMicrotask(() => trigger.current?.focus());
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (working) return;
    const value = draft.trim();
    if (!value) {
      await useAuto();
      return;
    }
    const next = await inspect(value);
    if (!next) return;
    const validationError = binaryInspectionError(provider, next);
    if (validationError) {
      setError(validationError);
      return;
    }
    if (!saveProviderBinaryPath(provider, value)) {
      setInspection(undefined);
      setError("Could not save the binary path.");
      return;
    }
    setOverridden(true);
    dismiss(true);
  };

  const useAuto = async () => {
    if (working) return;
    const next = await inspect(null);
    if (!next || binaryInspectionError(provider, next)) return;
    if (!saveProviderBinaryPath(provider, null)) {
      setInspection(undefined);
      setError("Could not save the binary path.");
      return;
    }
    setDraft("");
    setOverridden(false);
    dismiss(true);
  };

  const title = HARNESS_TITLE[provider];
  const restartRequired = providerBinaryPathChangePending(provider);

  return (
    <span ref={root} className="inline-flex align-middle">
      <button
        ref={trigger}
        type="button"
        aria-label={
          restartRequired
            ? `Show ${title} CLI details, restart required`
            : `Show ${title} CLI details`
        }
        aria-expanded={open}
        aria-controls={`${provider}-binary-popover`}
        aria-haspopup="dialog"
        title={`${title} CLI path${restartRequired ? " — restart required" : ""}`}
        onClick={() => {
          if (!open && !inspection && !working && !error) {
            void inspect(loadProviderBinaryPath(provider));
          }
          setOpen((value) => !value);
          setEditing(false);
        }}
        className={`grid size-6 place-items-center rounded hover:bg-content/10 focus-visible:outline-2 focus-visible:outline-accent ${
          restartRequired ? "text-amber-300" : "text-content/35 hover:text-content"
        }`}
      >
        <FolderOpen className="size-3.5" strokeWidth={1.75} />
      </button>
      {open ? (
        <Popover
          id={`${provider}-binary-popover`}
          role="dialog"
          aria-label={`${title} CLI details`}
          aria-busy={working}
          tabIndex={-1}
          anchor={root}
          side="bottom"
          align="start"
          width={440}
          className="p-3"
          autoFocus
          onKeyDown={(event) => {
            if (event.key !== "Tab") return;
            const focusable = Array.from(
              event.currentTarget.querySelectorAll<HTMLElement>(
                'button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
              ),
            );
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            if (!first || !last) return;
            if (event.shiftKey && document.activeElement === first) {
              event.preventDefault();
              last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault();
              first.focus();
            }
          }}
          onDismiss={(reason) => dismiss(reason === "escape")}
        >
          <div className="flex items-center justify-between gap-3">
            <span className="text-[12px] font-medium text-content">
              {title} CLI
            </span>
            <div className="flex items-center gap-1.5">
              <span className="rounded-full bg-content/10 px-1.5 py-0.5 text-[10px] text-content/50">
                Global path
              </span>
              <span className="rounded-full bg-content/10 px-1.5 py-0.5 text-[10px] text-content/50">
                {error
                  ? "Needs attention"
                  : restartRequired
                    ? "Restart required"
                    : overridden
                      ? "Configured"
                      : "Auto-detected"}
              </span>
            </div>
          </div>
          {editing ? (
            <form className="mt-2" onSubmit={submit}>
              <label
                htmlFor={`${provider}-binary-path`}
                className="text-[11px] text-content/50"
              >
                CLI path
              </label>
              <input
                id={`${provider}-binary-path`}
                ref={editInput}
                type="text"
                value={draft}
                placeholder={inspection?.path ?? "Auto-detected path"}
                disabled={working}
                autoFocus
                onChange={(event) => setDraft(event.target.value)}
                className="mt-1.5 h-8 w-full rounded-md border border-content/10 bg-content/[0.04] px-2 font-mono text-[11px] text-content outline-none placeholder:font-sans placeholder:text-content/35 focus:border-accent/45 disabled:opacity-50"
              />
              <p className="mt-1.5 text-[10px] text-content/40">
                Enter the absolute path to the CLI executable. Changes apply after restarting Watchman.
              </p>
              {error ? (
                <span
                  role="alert"
                  className="mt-1.5 block text-[11px] text-red-400"
                >
                  {error}
                </span>
              ) : null}
              <div className="mt-3 flex justify-end gap-2">
                <SecondaryButton
                  disabled={working}
                  onClick={() => {
                    setDraft(loadProviderBinaryPath(provider) ?? "");
                    setEditing(false);
                    queueMicrotask(() => trigger.current?.focus());
                  }}
                >
                  Cancel
                </SecondaryButton>
                {overridden ? (
                  <SecondaryButton
                    disabled={working}
                    onClick={() => void useAuto()}
                  >
                    Use auto-detected path
                  </SecondaryButton>
                ) : null}
                <SecondaryButton type="submit" disabled={working}>
                  Save path
                </SecondaryButton>
              </div>
            </form>
          ) : (
            <>
              <div className="mt-2 rounded-md border border-content/10 bg-content/[0.03] px-2.5 py-2">
                <span className="block max-h-12 overflow-y-auto whitespace-pre-wrap break-all font-mono text-[10px] text-content/65">
                  {inspection?.path ??
                    (error ? "CLI could not be resolved" : "Checking the selected CLI…")}
                </span>
                <span className="mt-1 block max-h-10 overflow-y-auto whitespace-pre-wrap break-words text-[10px] text-content/40">
                  {inspection?.version ??
                    (error ? "Retry to check this CLI" : "Checking version…")}
                </span>
              </div>
               {error ? (
                 <span
                   role="alert"
                   title={error}
                   className="mt-1.5 block max-h-20 overflow-y-auto whitespace-pre-wrap break-words text-[10px] leading-4 text-red-400"
                 >
                   {error}
                 </span>
               ) : null}
               {revealError ? (
                 <span
                   role="alert"
                   className="mt-1.5 block max-h-20 overflow-y-auto whitespace-pre-wrap break-words text-[10px] leading-4 text-red-400"
                 >
                   Could not open the CLI location: {revealError}
                 </span>
               ) : null}
               <div className="mt-3 flex justify-end gap-2">
                {error ? (
                  <SecondaryButton
                    disabled={working}
                    aria-label={`Retry ${title} ${
                      overridden ? "configured path" : "auto-detect"
                    }`}
                    onClick={() =>
                      void inspect(overridden ? draft.trim() || null : null)
                    }
                  >
                    <RefreshCw className="size-3.5" strokeWidth={1.75} />
                    {overridden ? "Retry configured path" : "Retry auto-detect"}
                  </SecondaryButton>
                ) : null}
                <SecondaryButton
                  aria-label={`Open ${title} CLI location`}
                  disabled={!inspection}
                  onClick={() => {
                    if (inspection) {
                      void revealPath(inspection.path).catch((cause) => {
                        setRevealError(
                          cause instanceof Error ? cause.message : String(cause),
                        );
                      });
                    }
                  }}
                >
                  <ExternalLink className="size-3.5" strokeWidth={1.75} />
                  Open location
                </SecondaryButton>
                <SecondaryButton
                  aria-label={`Edit ${title} CLI path`}
                  disabled={working}
                  onClick={() => setEditing(true)}
                >
                  <Pencil className="size-3.5" strokeWidth={1.75} />
                  Edit path
                </SecondaryButton>
              </div>
            </>
          )}
        </Popover>
      ) : null}
    </span>
  );
}

export function ProvidersPage({
  cwd,
  recents,
}: {
  cwd?: string;
  recents?: RecentProject[];
}) {
  useSyncExternalStore(subscribeModels, getModelSnapshot, getModelSnapshot);
  useSyncExternalStore(
    subscribeHarnessAvailability,
    getHarnessAvailabilitySnapshot,
    getHarnessAvailabilitySnapshot,
  );
  const providersRevision = useSyncExternalStore(
    subscribeProjectProviders,
    projectProvidersRevision,
    projectProvidersRevision,
  );
  void providersRevision;
  const [choice, setChoice] = useState(loadLastModelChoice);
  const [defaultModels, setDefaultModels] = useState(loadDefaultModels);
  const [claudeHooks, setClaudeHooks] = useState(loadClaudeHooks);
  const [scope, setScope] = useState<string>(GLOBAL_PROVIDER_SCOPE);
  const [hiddenGlobally, setHiddenGlobally] = useState(
    loadHiddenPickerProviders,
  );

  const scopeOptions = useMemo(() => {
    const options: { value: string; label: string; icon?: ReactNode }[] = [
      {
        value: GLOBAL_PROVIDER_SCOPE,
        label: "Global",
        icon: (
          <Globe
            className="size-3.5 shrink-0 text-content/60"
            strokeWidth={1.75}
          />
        ),
      },
    ];
    const seen = new Set<string>();
    for (const path of [cwd, ...(recents ?? []).map((entry) => entry.path)]) {
      if (!path || !looksLikeProject(path)) continue;
      const key = pathKey(path);
      if (seen.has(key)) continue;
      seen.add(key);
      options.push({
        value: path,
        label: projectName(path),
        icon: <ProjectScopeIcon path={path} />,
      });
    }
    return options;
  }, [cwd, recents]);

  const project = scope === GLOBAL_PROVIDER_SCOPE ? null : scope;
  const projectSettings = project ? loadProjectProviderSettings(project) : {};
  // A project without overrides inherits the global default provider, the same
  // way `defaultSessionChoice` resolves it for new conversations.
  const effectiveDefaultHarness = project
    ? firstEnabledHarness(
        project,
        projectSettings.defaultHarness ?? choice?.harness ?? "cursor",
      )
    : (choice?.harness ?? null);

  useEffect(() => {
    void probeHarnessAvailability();
  }, []);

  useEffect(() => {
    if (!scopeOptions.some((option) => option.value === scope)) {
      setScope(GLOBAL_PROVIDER_SCOPE);
    }
  }, [scope, scopeOptions]);

  const onClaudeHooks = (next: boolean) => {
    saveClaudeHooks(next);
    setClaudeHooks(next);
  };

  const onModelChange = (harness: HarnessId, model: string) => {
    if (project) {
      setProjectDefaultModel(project, harness, model);
      return;
    }
    saveDefaultModel(harness, model);
    setDefaultModels((prev) => ({ ...prev, [harness]: model }));
    if (choice?.harness === harness) {
      saveLastModelChoice(harness, model);
      setChoice({ harness, model });
    }
  };

  const onDefault = (harness: HarnessId, model: string) => {
    if (project) {
      setProjectDefaultProvider(project, harness, model);
      return;
    }
    saveLastModelChoice(harness, model);
    setDefaultModels((prev) => ({ ...prev, [harness]: model }));
    setChoice({ harness, model });
  };

  const onPickerVisible = (harness: HarnessId, visible: boolean) => {
    if (project) {
      setProjectProviderHidden(project, harness, !visible);
      return;
    }
    savePickerProviderVisible(harness, visible);
    setHiddenGlobally((prev) =>
      visible
        ? prev.filter((id) => id !== harness)
        : [...new Set([...prev, harness])],
    );
  };

  return (
    <>
      <ProviderAccountsSettings />

      <UsageDisplaySettings />

      <Group
        id="agent-clis"
        title="Agent CLIs"
        action={
          <Select
            label="Provider defaults scope"
            value={scope}
            options={scopeOptions}
            onChange={setScope}
          />
        }
        description={
          project
            ? `These defaults apply to ${projectName(project)} only. A provider with Show in picker off is also kept out of new conversations started in this project. CLI paths remain global for Watchman.`
            : "A provider is listed as installed once its CLI is found on your PATH. Uninstalled CLIs stay listed but are left out of the model picker, as are installed ones with Show in picker off. The model beside a provider is what its new conversations start with; Use by default picks the provider itself. CLI paths are global for Watchman and apply to every project."
        }
      >
        {HARNESSES.map((harness) => {
          const inPicker = project
            ? !(projectSettings.hidden ?? []).includes(harness) &&
              !hiddenGlobally.includes(harness)
            : !hiddenGlobally.includes(harness);
          // A globally hidden provider stays out of every project's picker, so
          // the project toggle is shown locked rather than appearing to work.
          const pickerLocked =
            project != null && hiddenGlobally.includes(harness);
          const selectedModel = project
            ? (projectSettings.models?.[harness] ??
              (projectSettings.defaultHarness === harness
                ? projectSettings.defaultModel
                : undefined) ??
              defaultModels[harness] ??
              (choice?.harness === harness
                ? choice.model
                : defaultModelId(harness)))
            : (defaultModels[harness] ??
              (choice?.harness === harness
                ? choice.model
                : defaultModelId(harness)));
          const isDefault = project
            ? effectiveDefaultHarness === harness
            : choice?.harness === harness;
          return (
            <ProviderRow
              key={harness}
              harness={harness}
              selectedModel={selectedModel}
              isDefault={isDefault}
              inPicker={inPicker}
              pickerLocked={pickerLocked}
              onDefault={onDefault}
              onModelChange={onModelChange}
              onPickerVisible={(visible) => onPickerVisible(harness, visible)}
            />
          );
        })}
      </Group>

      <div className="pt-8">
        <ProviderKeysSettings />
      </div>

      <ClaudeDeliverySetting />

      <Group title="Advanced">
        <Row
          id="claude-hooks"
          label="Claude Code hooks"
          description="Run the hooks configured in your settings.json files — PreToolUse command rewrites, blocks, notifications, and the rest — just as the Claude Code CLI would. Turn this off if a hook is misbehaving and you need the session back. Takes effect on the next turn."
        >
          <Toggle
            label="Claude Code hooks"
            on={claudeHooks}
            onChange={onClaudeHooks}
          />
        </Row>
      </Group>
    </>
  );
}

/** The Claude Code hooks-or-mod row's key among `SwitchSteps` rows; agent rows use the engine's ids. */
const DELIVERY_ROW = "claude-delivery";

/** What one switch changed, line by line, or that it is still running. */
function SwitchStepsList({ steps = [], switching = false }: { steps?: InstallStep[]; switching?: boolean }) {
  return (
    <div className="border-b border-content/5 px-4 py-2.5 text-[12px] last:border-b-0">
      {switching ? (
        <p className="text-content/55">Switching…</p>
      ) : (
        <ul aria-label="What the switch did" className="flex flex-col gap-0.5">
          {steps.map((s) => (
            <li key={s.id} className={s.status === "failed" ? "text-red-400" : "text-content/55"}>
              {s.label}
              {s.status === "skipped" ? " (skipped)" : s.status === "failed" ? " (failed)" : ""}
              {s.detail ? `: ${s.detail}` : ""}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const DELIVERY_OPTIONS: { value: ClaudeDelivery; label: string; confirm: string }[] = [
  {
    value: "mod",
    label: "Incord mod",
    confirm:
      "The Incord mod will run Incord in Claude Code, and the settings.json hooks are taken out. A Claude Code your organisation manages does not run the mod.",
  },
  {
    value: "hooks",
    label: "Settings hooks",
    confirm: "Claude Code will run Incord from its settings.json hooks, and the Incord mod stands down.",
  },
];

/** What the last switch in the card changed, shown under the row it came from. */
type SwitchSteps = { row: string; steps: InstallStep[] };

/** One agent's row: what the engine reports, and the files Incord is wired into. */
function providerDescription(provider: ProviderHooks): string {
  if (!provider.on) {
    return "Off: Incord's memory, rules and guard do not run in this agent, and setup leaves it alone. Its own hooks are untouched.";
  }
  if (!provider.installed) return "Not on this computer. Incord's setup wires it once it is.";
  return provider.wired.length > 0
    ? `Wired in ${provider.wired.join(", ")}.`
    : "On, but no file holds Incord's entries yet; the next setup wires it.";
}

/**
 * How each agent reaches Incord's memory, rules and guard. One row per agent
 * the engine lists (memory/model/providerHooks.ts), in its order, each turned
 * on or off; off asks first, since it disarms the guard for that agent.
 * Claude Code also chooses between the Incord mod (Watchman's default, which
 * the engine's launch setup applies until the owner chooses) and its settings
 * hooks (memory/model/claudeMod.ts),
 * a choice the engine refuses while Claude Code is off. Every switch shows
 * the engine's status after it, with one line per thing it changed.
 */
function ClaudeDeliverySetting() {
  const [status, setStatus] = useState<ClaudeModStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const [providers, setProviders] = useState<ProviderHooks[] | null>(null);
  const [providersFailed, setProvidersFailed] = useState(false);
  const [changed, setChanged] = useState<SwitchSteps | null>(null);
  const [asking, setAsking] = useState<ClaudeDelivery | null>(null);
  const [turningOff, setTurningOff] = useState<ProviderHooks | null>(null);
  /** The row a switch is running for; one at a time. */
  const [busy, setBusy] = useState<string | null>(null);

  const readClaudeMod = () =>
    fetchClaudeMod()
      .then((next) => {
        setStatus(next);
        setFailed(false);
      })
      .catch(() => setFailed(true));

  useEffect(() => {
    void readClaudeMod();
    fetchProviders()
      .then((next) => {
        setProviders(next);
        setProvidersFailed(false);
      })
      .catch(() => setProvidersFailed(true));
  }, []);

  const choose = async (delivery: ClaudeDelivery) => {
    setBusy(DELIVERY_ROW);
    try {
      const change = await setClaudeDelivery(delivery);
      setStatus(change.status);
      setChanged({ row: DELIVERY_ROW, steps: change.steps });
      setProviders((list) =>
        list?.map((p) => (p.id === "claude" ? { ...p, delivery: change.status.delivery } : p)) ?? null,
      );
      if (switchWorked(change)) clearError("providers:claude-delivery");
      else reportError("providers:claude-delivery", "The switch did not fully apply", "See the lines under Claude Code in Settings › Providers.");
    } catch (reason) {
      reportError("providers:claude-delivery", "Couldn't switch the Claude Code connection", reasonText(reason));
    } finally {
      setBusy(null);
    }
  };

  const turn = async (provider: ProviderHooks, on: boolean) => {
    setBusy(provider.id);
    const errorKey = `providers:hooks-${provider.id}`;
    try {
      const change = await setProviderHooks(provider.id, on);
      const next = change.provider;
      if (next) setProviders((list) => list?.map((p) => (p.id === next.id ? next : p)) ?? null);
      setChanged({ row: provider.id, steps: change.steps });
      // Claude Code's mod goes and comes with it.
      if (provider.id === "claude") void readClaudeMod();
      if (switchWorked(change)) clearError(errorKey);
      else reportError(errorKey, `${provider.label} did not fully switch`, `See the lines under ${provider.label} in Settings › Providers.`);
    } catch (reason) {
      reportError(errorKey, `Couldn't turn ${provider.label} ${on ? "on" : "off"}`, reasonText(reason));
    } finally {
      setBusy(null);
    }
  };

  const claude = providers?.find((p) => p.id === "claude") ?? null;
  // While the engine has said nothing about Claude Code, its own route decides.
  const claudeOff = claude !== null && !claude.on;
  const asked = DELIVERY_OPTIONS.find((option) => option.value === asking);
  const files = status
    ? status.files.current
      ? `Mod files up to date${status.files.version ? ` (v${status.files.version})` : ""}.`
      : "Mod files not yet written by this version; they come with the next setup."
    : "";
  const profiles = (status?.profiles ?? [])
    .map((p) =>
      !p.installed
        ? `${p.profile}: mod not installed.`
        : p.current
          ? `${p.profile}: mod installed${p.version ? ` (v${p.version})` : ""}.`
          : `${p.profile}: an older mod (${p.version ? `v${p.version}` : "unknown"}), updated on the next setup.`,
    )
    .join(" ");

  const stepsFor = (row: string) =>
    busy === row ? (
      <SwitchStepsList switching />
    ) : changed?.row === row && changed.steps.length > 0 ? (
      <SwitchStepsList steps={changed.steps} />
    ) : null;

  const deliveryRow = (
    <>
      <Row
        label="Claude Code runs Incord through"
        description={
          claudeOff
            ? "Turn Claude Code on above to choose between the Incord mod and its settings hooks."
            : `The Incord mod hands Incord's memory to the model whole, without the agent having to ask; the settings hooks pass a long answer on only as a preview. One of the two runs, never both. A Claude Code your organisation manages does not run the mod, so choose the settings hooks there.${
                status ? ` ${files}${profiles ? ` ${profiles}` : ""}` : ""
              }`
        }
      >
        {status ? (
          <Segmented
            label="How Claude Code reaches Incord"
            value={status.delivery}
            options={DELIVERY_OPTIONS}
            disabled={claudeOff || busy !== null}
            onChange={(next) => {
              if (next !== status.delivery) setAsking(next);
            }}
          />
        ) : (
          <span className="text-[12px] text-content/45">{failed ? "Not available" : "Checking…"}</span>
        )}
      </Row>
      {stepsFor(DELIVERY_ROW)}
    </>
  );

  return (
    <Group
      id="claude-delivery"
      title="How agents reach Incord"
      description="Whether each agent runs Incord's memory, rules and guard, as Incord reports it."
    >
      {providers ? (
        providers.map((provider) => (
          <Fragment key={provider.id}>
            <Row label={provider.label} description={providerDescription(provider)}>
              <Toggle
                label={provider.label}
                on={provider.on}
                disabled={busy !== null}
                onChange={(on) => {
                  if (on) void turn(provider, true);
                  else setTurningOff(provider);
                }}
              />
            </Row>
            {stepsFor(provider.id)}
            {provider.id === "claude" ? deliveryRow : null}
          </Fragment>
        ))
      ) : null}
      {/* Claude Code's own route answers even when the list leaves it out. */}
      {providers && !claude ? deliveryRow : null}
      {!providers ? (
        <>
          {deliveryRow}
          <Row label="Other agents">
            <span className="text-[12px] text-content/45">
              {providersFailed ? "Not available" : "Checking…"}
            </span>
          </Row>
        </>
      ) : null}

      {turningOff ? (
        <ConfirmDialog
          title={`Turn off ${turningOff.label}?`}
          body={`Incord's memory, rules and guard stop running in this agent, so nothing guards what it does. Only Incord's own entries are taken out of its files, each file backed up first; its own hooks stay.${
            turningOff.id === "claude" ? " The Incord mod is taken out too." : ""
          } It stays off across launches until you turn it on here.`}
          confirmLabel="Turn off"
          danger
          onCancel={() => setTurningOff(null)}
          onConfirm={() => {
            const provider = turningOff;
            setTurningOff(null);
            void turn(provider, false);
          }}
        />
      ) : null}

      {asked ? (
        <ConfirmDialog
          title={`Switch Claude Code to the ${asked.label}?`}
          body={asked.confirm}
          confirmLabel={`Use the ${asked.label}`}
          onCancel={() => setAsking(null)}
          onConfirm={() => {
            setAsking(null);
            void choose(asked.value);
          }}
        />
      ) : null}
    </Group>
  );
}

/** The icon the project rail shows: custom logo, else the project mascot. */
function ProjectScopeIcon({ path }: { path: string }) {
  const logos = useTabGroupLogos();
  const [colors] = useState(loadTabGroupColors);
  const [customColors] = useState(loadTabGroupCustomColors);
  const [mascots] = useState(loadTabGroupMascots);
  const key = projectKey(path);
  const name = projectName(path);
  const logoPath = resolveTabGroupLogo(key, logos);
  if (logoPath) {
    return (
      <ProjectLogoIcon
        path={logoPath}
        className="size-4 rounded-sm"
        imageClassName="size-4"
      />
    );
  }
  return (
    <ProjectMascot
      project={name}
      color={resolveTabGroupColor(key, colors, customColors, name)}
      name={resolveTabGroupMascot(key, mascots)}
      className="size-3.5"
    />
  );
}

function ProviderRow({
  harness,
  selectedModel,
  isDefault,
  inPicker,
  pickerLocked = false,
  onDefault,
  onModelChange,
  onPickerVisible,
}: {
  harness: HarnessId;
  selectedModel: string;
  isDefault: boolean;
  inPicker: boolean;
  /** Globally hidden providers cannot be turned on per project. */
  pickerLocked?: boolean;
  onDefault: (harness: HarnessId, model: string) => void;
  onModelChange: (harness: HarnessId, model: string) => void;
  onPickerVisible: (visible: boolean) => void;
}) {
  const models = modelsFor(harness);
  const available = isHarnessAvailable(harness);
  const current =
    models.length > 0 ? resolveModel(harness, selectedModel) : null;

  useEffect(() => {
    if (!available || hasLiveCatalog(harness)) return;
    void refreshHarnessCatalogs([harness]);
  }, [available, harness]);

  return (
    <Row
      label={
        <span className="flex items-center gap-2">
          <HarnessIcon harness={harness} className="size-4 shrink-0" />
          {HARNESS_TITLE[harness]}
          <ProviderBinaryControl provider={harness} />
          {isDefault ? (
            <span className="rounded-full bg-content/10 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-content/60">
              Default
            </span>
          ) : null}
        </span>
      }
      description={
        available
          ? `${models.length} ${models.length === 1 ? "model" : "models"} available.`
          : harnessUnavailableHint(harness)
      }
    >
      {current ? (
        <Select
          label={`${HARNESS_TITLE[harness]} model`}
          value={current.id}
          onChange={(next) => onModelChange(harness, next)}
          onOpen={() => {
            // Opening the dropdown is an explicit refresh: fallbacks keep
            // `models` non-empty, and routine refreshes skip once a live
            // catalog exists, so force this one past that skip.
            if (available) {
              void refreshHarnessCatalogs([harness], { force: true });
            }
          }}
          options={models.map((item) => ({
            value: item.id,
            label: item.name,
          }))}
        />
      ) : null}
      <SecondaryButton
        onClick={() => current && onDefault(harness, current.id)}
        disabled={isDefault || !current}
      >
        {isDefault ? "Default" : "Use by default"}
      </SecondaryButton>
      {available ? (
        <div className="flex items-center gap-2">
          <span className="text-[12px] text-content/50">
            {pickerLocked ? "Hidden globally" : "Show in picker"}
          </span>
          <Toggle
            label={`Show ${HARNESS_TITLE[harness]} in the model picker`}
            on={inPicker}
            onChange={onPickerVisible}
            disabled={pickerLocked}
          />
        </div>
      ) : null}
    </Row>
  );
}
