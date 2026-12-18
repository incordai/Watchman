// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { openUrl } from "@tauri-apps/plugin-opener";
import { useCallback, useEffect, useState } from "react";
import { CLOUD_WEB } from "../../../config/engineApi";
import { FolderIconButton } from "../../../shared/ui/FolderIconButton";
import { PrivateText } from "../../../shared/ui/PrivateText";
import { MEMORY_ENGINE_ORIGIN } from "../../memory/model/memoryEngine";
import { clearError, reportError } from "../../notifications/model/errorNotices";
import { isOfflineError } from "../../notifications/model/networkStatus";
import { OfflineBadge } from "../../../shared/ui/OfflineBadge";
import { errorText, fetchBindings } from "../../team/model/teamEngine";
import {
  Block,
  Card,
  ConfirmDialog,
  DANGER_BUTTON,
  INPUT,
  Notice,
  PRIMARY_BUTTON,
  Row,
  SECONDARY_BUTTON,
  SecretBox,
  Spinner,
  type PendingConfirm,
} from "../../team/ui/parts";
import {
  fetchEmbedSettings,
  fetchEngineHealth,
  fetchSyncStatus,
  MAX_EMBED_PACE,
  MCP_URL,
  parsePace,
  saveEmbedMode,
  saveEmbedPace,
  startCloudSync,
  stopCloudSync,
  stopSyncSummary,
  stopSyncWarning,
  type EmbedMode,
  type EmbedSettings,
  type EngineHealth,
  type SyncStatus,
} from "../model/accountEngine";
import {
  describeEngineHost,
  engineHostBusy,
  fetchEngineHostStatus,
  onEngineHostStatus,
  repairEngineHost,
  setupFailures,
  type EngineHostStatus,
} from "../model/engineHost";
import { hasMemoryPlan } from "../model/cloudAuth";
import { chooseMemoryServer, INCORD_CLOUD, type MemoryServerKind } from "../model/memoryServer";
import { ApiKeysCard, CloudSignInRow, useCloudOverview, useCloudSignedIn, useMemoryServer } from "./CloudAccount";
import { SettingsTabs } from "../../settings/ui/settingsControls";

/** Where Incord Cloud's memory plans are chosen. */
const PRICING_URL = `${INCORD_CLOUD.web}${CLOUD_WEB.pricing}`;

type Loaded<T> = { value: T; error: null } | { value: null; error: string } | null;

/** Reads one thing from the engine; a failure goes to a card under `key`, titled `title`. */
const load = <T,>(read: () => Promise<T>, set: (next: Loaded<T>) => void, key: string, title: string) =>
  read().then(
    (value) => {
      clearError(key);
      set({ value, error: null });
    },
    (reason: unknown) => {
      const error = errorText(reason);
      reportError(key, title, {
        say: "Watchman could not reach Incord on this computer. Make sure Incord is running, then try again.",
        details: `From the memory engine at ${MEMORY_ENGINE_ORIGIN}: ${error}`,
      });
      set({ value: null, error });
    },
  );

async function executeStopCloudSync(setNote: (note: string | null) => void) {
  try {
    const result = await stopCloudSync();
    const summary = stopSyncSummary(result);
    if (summary.ok) {
      clearError("account:stop-sync");
      setNote(summary.text);
      return;
    }
    reportError(
      "account:stop-sync",
      result.stopped ? "Couldn't revoke access tokens" : "Couldn't stop cloud sync",
      {
        say: result.stopped
          ? "Syncing stopped, but this device's access to your cloud account was not removed. Try again from your account page."
          : "Cloud sync is still on. Try stopping it again.",
        details: summary.text,
      },
    );
  } catch (reason) {
    reportError("account:stop-sync", "Couldn't stop cloud sync", {
      say: "Incord did not answer, so this device may still be syncing. Try again in a moment.",
      details: errorText(reason),
    });
  }
}

async function executeStartCloudSync(setNote: (note: string | null) => void) {
  try {
    const result = await startCloudSync();
    if (result.linked) {
      clearError("account:start-sync");
      setNote(result.note || "Cloud sync is on.");
      return;
    }
    reportError("account:start-sync", "Couldn't turn on cloud sync", {
      say: "Cloud sync did not start. Check that you are signed in to Incord, then try again.",
      details: result.error,
    });
  } catch (reason) {
    reportError("account:start-sync", "Couldn't turn on cloud sync", {
      say: "Watchman could not reach Incord on this computer. Make sure Incord is running, then try again.",
      details: `From the memory engine at ${MEMORY_ENGINE_ORIGIN}: ${errorText(reason)}`,
    });
  }
}

function useAccountSyncState() {
  const [sync, setSync] = useState<Loaded<SyncStatus>>(null);
  const [engine, setEngine] = useState<Loaded<EngineHealth>>(null);
  const [note, setNote] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<PendingConfirm | null>(null);
  const [stopping, setStopping] = useState(false);
  const [starting, setStarting] = useState(false);

  const refresh = useCallback(() => {
    void load(
      fetchSyncStatus,
      (next) => {
        setSync(next);
        const health = next?.value?.health;
        if (health?.state === "failing")
          reportError("account:cloud-sync", "Cloud sync is failing", {
            say: "Your changes are not reaching the cloud right now. Check your internet connection; it keeps trying.",
            details: health.lastError || "Sync rounds are not completing.",
          });
        else if (next?.value) clearError("account:cloud-sync");
      },
      "account:sync-status",
      "Couldn't read the sync status",
    );
    void load(fetchEngineHealth, setEngine, "account:engine", "Couldn't reach the memory engine");
  }, []);
  useEffect(refresh, [refresh]);

  const stop = async () => {
    setStopping(true);
    setNote(null);
    await executeStopCloudSync(setNote);
    setStopping(false);
    refresh();
  };

  const start = async () => {
    setStarting(true);
    setNote(null);
    await executeStartCloudSync(setNote);
    setStarting(false);
    refresh();
  };

  const askStop = async () => {
    let teams: number | null = null;
    try {
      teams = (await fetchBindings()).bindings.filter((b) => !b.removed).length;
    } catch {
      // Device sync unreachable: warn without a count, never claim zero.
    }
    const warning = stopSyncWarning(teams);
    if (!warning) {
      void stop();
      return;
    }
    setConfirm({
      title: "Stop cloud sync?",
      body: warning,
      confirmLabel: "Stop sync anyway",
      danger: true,
      run: () => void stop(),
    });
  };

  return { sync, engine, note, confirm, setConfirm, stopping, starting, refresh, start, askStop };
}

/**
 * Settings › Account: this machine's standing with Incord — whether its memory
 * syncs to an account, the connector other apps use to reach it, the engine it
 * talks to, and which model embeds. Ported from the Incord dashboard's
 * `Account.tsx`, backed by the local engine only.
 */
export function AccountPage() {
  const { sync, engine, note, confirm, setConfirm, stopping, starting, refresh, start, askStop } =
    useAccountSyncState();
  const signedIn = useCloudSignedIn();
  const server = useMemoryServer();
  const overview = useCloudOverview();
  // Incord Cloud refuses every sync round without the plan, so sync is not
  // offered until the account shows one. An unread account is not taken as planless.
  const needsPlan = server.kind === "incord" && overview !== null && !hasMemoryPlan(overview);
  const status = sync?.value ?? null;

  return (
    <>
      {note ? (
        <div className="mb-5">
          <Notice tone="ok">{note}</Notice>
        </div>
      ) : null}

      <SettingsTabs
        label="Account sections"
        tabs={[
          {
            id: "sync",
            label: "Account",
            description:
              "Cloud sync puts this machine's memory under your Incord account id, so every device reads the same memory.",
            content: (
              <div className="space-y-6">
                <CloudSyncCard
                  sync={sync}
                  status={status}
                  overview={overview}
                  signedIn={signedIn}
                  needsPlan={needsPlan}
                  stopping={stopping}
                  starting={starting}
                  onStart={() => void start()}
                  onAskStop={() => void askStop()}
                />
                <MemoryServerCard syncOn={status?.linked === true} />
              </div>
            ),
          },
          {
            id: "apps",
            label: "Apps",
            description: "API keys and OAuth MCP connection for external AI apps on this computer.",
            content: <ConnectAppsTab />,
          },
          {
            id: "engine",
            label: "Engine",
            description:
              "The Incord engine on this computer that Watchman reads and writes, plus embedding configuration.",
            content: <MemoryEngineTab engine={engine} onRefresh={refresh} />,
          },
        ]}
      />

      {confirm ? (
        <ConfirmDialog
          title={confirm.title}
          body={confirm.body}
          confirmLabel={confirm.confirmLabel}
          danger={confirm.danger}
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            setConfirm(null);
            confirm.run();
          }}
        />
      ) : null}
    </>
  );
}

function CloudSyncCard({
  sync,
  status,
  overview,
  signedIn,
  needsPlan,
  stopping,
  starting,
  onStart,
  onAskStop,
}: {
  sync: Loaded<SyncStatus>;
  status: SyncStatus | null;
  overview: ReturnType<typeof useCloudOverview>;
  signedIn: boolean;
  needsPlan: boolean;
  stopping: boolean;
  starting: boolean;
  onStart: () => void;
  onAskStop: () => void;
}) {
  const failing = status?.health?.state === "failing";
  return (
    <Card
      title="Incord account"
      description="Cloud sync puts this machine's memory under your Incord account id, so every device reads the same memory. Until it is on, everything stays on this machine."
    >
      <CloudSignInRow syncOn={status?.linked === true} overview={overview} />
      {sync === null ? (
        <Spinner label="Reading sync status…" />
      ) : sync.error !== null ? (
        <Block>
          {isOfflineError(sync.error) ? (
            <OfflineBadge compact />
          ) : (
            <span className="text-[12px] text-content/45">Not available</span>
          )}
        </Block>
      ) : status?.linked ? (
        <LinkedSyncRow status={status} failing={failing} stopping={stopping} onAskStop={onAskStop} />
      ) : (
        <UnlinkedSyncRow signedIn={signedIn} needsPlan={needsPlan} starting={starting} onStart={onStart} />
      )}
    </Card>
  );
}

function LinkedSyncRow({
  status,
  failing,
  stopping,
  onAskStop,
}: {
  status: SyncStatus;
  failing: boolean;
  stopping: boolean;
  onAskStop: () => void;
}) {
  const description = failing ? (
    "Sync rounds are not completing."
  ) : status.account ? (
    <span className="inline-flex flex-wrap items-center gap-1">
      <span>Syncing under account</span>
      <PrivateText value={status.account} label="account" />
      <span>. Rotating the sync key doesn't move your data.</span>
    </span>
  ) : (
    "This machine's memory syncs to your account."
  );
  return (
    <Row
      label={
        <span className="inline-flex items-center gap-2">
          <Dot tone={failing ? "warn" : "ok"} />
          {failing ? "Cloud sync failing" : "Cloud sync on"}
        </span>
      }
      description={description}
    >
      <button type="button" className={DANGER_BUTTON} disabled={stopping} onClick={onAskStop}>
        {stopping ? "Stopping…" : "Stop cloud sync"}
      </button>
    </Row>
  );
}

function UnlinkedSyncRow({
  signedIn,
  needsPlan,
  starting,
  onStart,
}: {
  signedIn: boolean;
  needsPlan: boolean;
  starting: boolean;
  onStart: () => void;
}) {
  const description = !signedIn
    ? "This machine's memory stays local. Sign in above to turn sync on."
    : needsPlan
      ? "Cloud sync on Incord Cloud needs a memory plan, and this account has none. Memory stays on this machine meanwhile."
      : "This machine's memory stays local until you turn sync on.";
  return (
    <Row
      label={
        <span className="inline-flex items-center gap-2">
          <Dot tone="off" />
          Cloud sync off
        </span>
      }
      description={description}
    >
      {!signedIn ? null : needsPlan ? (
        <button type="button" className={PRIMARY_BUTTON} onClick={() => void openUrl(PRICING_URL)}>
          See memory plans
        </button>
      ) : (
        <button type="button" className={PRIMARY_BUTTON} disabled={starting} onClick={onStart}>
          {starting ? "Turning on…" : "Turn on cloud sync"}
        </button>
      )}
    </Row>
  );
}

function ConnectAppsTab() {
  return (
    <div className="space-y-6">
      <ApiKeysCard />
      <Card
        title="Connect other AI apps"
        description="Add your memory to another app as an MCP connector. It signs in over OAuth, so any app that supports it can read and write your memory — no key to paste."
      >
        <Block>
          <SecretBox label="Connector URL" value={MCP_URL} />
        </Block>
        <Block>
          <p className="text-[12px] leading-relaxed text-content/55">
            This address only resolves on <b className="font-medium text-content/75">this machine</b>, so apps running
            here (the CLI, a desktop client) can use it. A hosted app, like a browser-based assistant, cannot reach
            127.0.0.1.
          </p>
          <ol className="mt-2 list-decimal space-y-0.5 pl-4 text-[12px] leading-relaxed text-content/55">
            <li>In the other app, open its connector settings and add a custom connector.</li>
            <li>Paste the URL above and continue.</li>
            <li>Approve on the Incord consent screen.</li>
          </ol>
        </Block>
      </Card>
    </div>
  );
}

function MemoryEngineTab({ engine, onRefresh }: { engine: Loaded<EngineHealth>; onRefresh: () => void }) {
  const tone = engine === null ? "off" : engine.value?.ok ? "ok" : "bad";
  const label = engine === null ? "Checking…" : engine.value?.ok ? "Connected" : "Unreachable";
  return (
    <div className="space-y-6">
      <Card title="Memory engine" description="The Incord engine on this computer that Watchman reads and writes.">
        <Row
          label={
            <span className="inline-flex items-center gap-2">
              <Dot tone={tone} />
              {label}
            </span>
          }
          description="Memory engine address and status."
          status={`${MEMORY_ENGINE_ORIGIN}${engine?.value?.version ? ` · version ${engine.value.version}` : ""}`}
        >
          <button type="button" className={SECONDARY_BUTTON} onClick={onRefresh}>
            Check again
          </button>
        </Row>
        <EngineHostRows onSettled={onRefresh} />
      </Card>

      <EmbeddingModel />
    </div>
  );
}

/**
 * Settings › Account › Memory server: where cloud sync keeps this machine's
 * memory — Incord Cloud (a paid memory plan) or a server the owner runs from
 * the Incord server code. Fixed while sync is on: the engine keeps syncing to
 * the server it was linked to, so switching here would only mislead.
 */
function MemoryServerCard({ syncOn }: { syncOn: boolean }) {
  const server = useMemoryServer();
  const [kind, setKind] = useState<MemoryServerKind>(server.kind);
  const [gateway, setGateway] = useState(server.kind === "own" ? server.gateway : "");
  const [web, setWeb] = useState(server.kind === "own" ? server.web : "");
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const choose = (choice: Parameters<typeof chooseMemoryServer>[0]) => {
    const refused = chooseMemoryServer(choice);
    setProblem(refused);
    setSaved(refused === null);
  };

  const editing =
    kind === "own" && (server.kind !== "own" || gateway.trim() !== server.gateway || web.trim() !== server.web);

  return (
    <Card
      title="Memory server"
      description="Where cloud sync keeps a copy of this machine's memory for your other devices. Memory always lives on this computer first."
    >
      <Block>
        <div role="radiogroup" aria-label="Memory server" className="flex gap-2">
          <ModeOption
            label="Incord Cloud"
            hint={`Hosted by Incord (${INCORD_CLOUD.gateway}). Needs a paid memory plan.`}
            selected={kind === "incord"}
            disabled={syncOn}
            onSelect={() => {
              setKind("incord");
              choose({ kind: "incord" });
            }}
          />
          <ModeOption
            label="My own server"
            hint="A server you run from the Incord server code."
            selected={kind === "own"}
            disabled={syncOn}
            onSelect={() => {
              setKind("own");
              setSaved(false);
              setProblem(null);
            }}
          />
        </div>
      </Block>
      {kind === "incord" ? (
        <Row label="Memory plans" description="Cloud sync on Incord Cloud is part of a paid memory plan.">
          <button type="button" className={SECONDARY_BUTTON} onClick={() => void openUrl(PRICING_URL)}>
            See plans
          </button>
        </Row>
      ) : (
        <OwnMemoryServerForm
          gateway={gateway}
          web={web}
          syncOn={syncOn}
          editing={editing}
          onGatewayChange={(next) => {
            setGateway(next);
            setSaved(false);
          }}
          onWebChange={(next) => {
            setWeb(next);
            setSaved(false);
          }}
          onSubmit={() => choose({ kind: "own", gateway, web })}
        />
      )}
      <MemoryServerFeedback syncOn={syncOn} problem={problem} saved={saved} gateway={server.gateway} />
    </Card>
  );
}

function OwnMemoryServerForm({
  gateway,
  web,
  syncOn,
  editing,
  onGatewayChange,
  onWebChange,
  onSubmit,
}: {
  gateway: string;
  web: string;
  syncOn: boolean;
  editing: boolean;
  onGatewayChange: (next: string) => void;
  onWebChange: (next: string) => void;
  onSubmit: () => void;
}) {
  return (
    <Block>
      <form
        className="space-y-2"
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        <input
          aria-label="Server address"
          value={gateway}
          disabled={syncOn}
          onChange={(event) => onGatewayChange(event.target.value)}
          placeholder="Server address, e.g. https://memory.example.com"
          className={INPUT}
        />
        <input
          aria-label="Website (optional)"
          value={web}
          disabled={syncOn}
          onChange={(event) => onWebChange(event.target.value)}
          placeholder="Its website, where the browser lands after sign-in (optional)"
          className={INPUT}
        />
        <div className="flex justify-end">
          <button type="submit" className={PRIMARY_BUTTON} disabled={syncOn || !gateway.trim() || !editing}>
            Use this server
          </button>
        </div>
      </form>
    </Block>
  );
}

function MemoryServerFeedback({
  syncOn,
  problem,
  saved,
  gateway,
}: {
  syncOn: boolean;
  problem: string | null;
  saved: boolean;
  gateway: string;
}) {
  if (syncOn) {
    return (
      <Block>
        <span className="text-[12px] text-content/55">Stop cloud sync below to change the server.</span>
      </Block>
    );
  }
  if (problem) {
    return (
      <Block>
        <span className="text-[12px] text-red-400">{problem}</span>
      </Block>
    );
  }
  if (saved) {
    return (
      <Block>
        <span className="text-[12px] text-emerald-400">
          Using {gateway}. Sign in to it below, then turn on cloud sync.
        </span>
      </Block>
    );
  }
  return null;
}

/**
 * The engine Watchman ships: what the desktop did to keep it running
 * (`src-tauri/src/memory_engine/`), live, and a way to run that again. A
 * Watchman with no desktop behind it (the phone) has no such status, and
 * shows nothing here.
 */
function EngineHostRows({ onSettled }: { onSettled: () => void }) {
  const [status, setStatus] = useState<EngineHostStatus | null>(null);
  const [asking, setAsking] = useState(false);

  useEffect(() => {
    let live = true;
    let unlisten: (() => void) | null = null;
    fetchEngineHostStatus().then(
      (s) => {
        if (live) setStatus(s);
      },
      () => {},
    );
    onEngineHostStatus((s) => {
      setStatus(s);
      if (!engineHostBusy(s)) onSettled();
    }).then(
      (stop) => {
        if (live) unlisten = stop;
        else stop();
      },
      () => {},
    );
    return () => {
      live = false;
      unlisten?.();
    };
  }, [onSettled]);

  if (!status) return null;
  const { tone, label } = describeEngineHost(status);
  const busy = engineHostBusy(status) || asking;
  const repair = async () => {
    setAsking(true);
    try {
      await repairEngineHost();
      clearError("account:engine-repair");
    } catch (reason) {
      reportError("account:engine-repair", "Couldn't check the memory engine", {
        say: "Watchman could not check on Incord. Try again in a moment.",
        details: errorText(reason),
      });
    } finally {
      setAsking(false);
    }
  };

  return (
    <>
      <Row
        label={
          <span className="inline-flex items-center gap-2">
            <Dot tone={tone} />
            {label}
          </span>
        }
        description={status.message || undefined}
      >
        {status.engine ? (
          <button type="button" className={SECONDARY_BUTTON} disabled={busy} onClick={() => void repair()}>
            {busy ? "Working…" : "Repair"}
          </button>
        ) : null}
      </Row>
      <EngineHostDetails status={status} busy={busy} />
    </>
  );
}

function EngineHostDetails({ status, busy }: { status: EngineHostStatus; busy: boolean }) {
  const failedSteps = setupFailures(status).length;
  return (
    <>
      {status.engine ? (
        <Block>
          <p className="text-[12px] leading-relaxed text-content/55">
            {status.supervised
              ? "Your computer keeps it running in the background, even when Watchman is closed."
              : "Nothing restarts it if it stops; Repair sets that up again."}{" "}
            {status.steps.length
              ? `Agents connected: ${status.steps.length - failedSteps} of ${status.steps.length} steps done.`
              : ""}{" "}
            {status.logFile ? (
              <span className="inline-flex items-center gap-1 align-middle">
                <span>Log folder:</span>
                <FolderIconButton path={status.logFile} label="Open log folder" />
              </span>
            ) : null}
          </p>
        </Block>
      ) : null}
      {status.problems.length ? (
        <Block>
          <ul className="list-disc space-y-0.5 pl-4 text-[12px] leading-relaxed text-amber-400">
            {status.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </Block>
      ) : null}
      {busy && status.output.length ? (
        <Block>
          <pre className="max-h-32 overflow-auto whitespace-pre-wrap text-[11px] text-content/50">
            {status.output.slice(-6).join("\n")}
          </pre>
        </Block>
      ) : null}
    </>
  );
}

function useEmbedSettingsState() {
  const [settings, setSettings] = useState<Loaded<EmbedSettings>>(null);
  const [paceDraft, setPaceDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    void load(
      fetchEmbedSettings,
      (next) => {
        setSettings(next);
        if (next?.value && next.value.pace !== null) setPaceDraft(String(next.value.pace));
      },
      "account:embed-settings",
      "Couldn't read the embedding settings",
    );
  }, []);

  const current = settings?.value ?? null;
  const pace = parsePace(paceDraft);

  const pick = async (mode: EmbedMode) => {
    if (!current || current.modeLocked || mode === current.mode) return;
    setSaving(true);
    setNote(null);
    try {
      await saveEmbedMode(mode);
      setSettings({ value: { ...current, mode }, error: null });
      clearError("account:embed");
      setNote(
        mode === "local"
          ? "Local model only — free and private. Applies to the next embed."
          : "Manthan Embeddings API — free with your Incord account, with automatic local model fallback if offline or rate-limited.",
      );
    } catch (reason) {
      reportError("account:embed", "Couldn't save the embedding setting", {
        say: "Your choice was not saved. Pick it again.",
        details: errorText(reason),
      });
    } finally {
      setSaving(false);
    }
  };

  const savePace = async () => {
    if (!current || pace === null) return;
    setSaving(true);
    setNote(null);
    try {
      await saveEmbedPace(pace);
      setSettings({ value: { ...current, pace }, error: null });
      clearError("account:embed");
      setNote(
        pace === 0
          ? "No limit — the backlog drains as fast as the machine allows."
          : `Background embedding paced to ${pace} rows a minute.`,
      );
    } catch (reason) {
      reportError("account:embed", "Couldn't save the embedding setting", {
        say: "Your choice was not saved. Pick it again.",
        details: errorText(reason),
      });
    } finally {
      setSaving(false);
    }
  };

  return { settings, current, paceDraft, setPaceDraft, pace, saving, note, pick, savePace };
}

/**
 * Which model turns memories into search vectors. The local model is the
 * default; the metered API is only ever used when picked here. Applies to the
 * next embed, no restart.
 */
function EmbeddingModel() {
  const { settings, current, paceDraft, setPaceDraft, pace, saving, note, pick, savePace } = useEmbedSettingsState();

  return (
    <Card
      title="Embedding model"
      description={`Which model turns your memories into search vectors. Your choice applies on this machine immediately — the API is never used unless you pick it here.${
        current?.modeLocked ? " Pinned by the operator through MEMORY_EMBED_MODE, so it can't be changed here." : ""
      }`}
    >
      {settings === null ? (
        <Spinner label="Reading…" />
      ) : settings.error !== null ? (
        <Block>
          {isOfflineError(settings.error) ? (
            <OfflineBadge compact />
          ) : (
            <span className="text-[12px] text-content/45">Not available</span>
          )}
        </Block>
      ) : (
        <EmbeddingModelControls
          value={settings.value}
          paceDraft={paceDraft}
          pace={pace}
          saving={saving}
          note={note}
          onPick={(mode) => void pick(mode)}
          onPaceDraftChange={setPaceDraft}
          onSavePace={() => void savePace()}
        />
      )}
    </Card>
  );
}

function EmbeddingModelControls({
  value,
  paceDraft,
  pace,
  saving,
  note,
  onPick,
  onPaceDraftChange,
  onSavePace,
}: {
  value: EmbedSettings;
  paceDraft: string;
  pace: number | null;
  saving: boolean;
  note: string | null;
  onPick: (mode: EmbedMode) => void;
  onPaceDraftChange: (next: string) => void;
  onSavePace: () => void;
}) {
  return (
    <>
      <Block>
        <div role="radiogroup" aria-label="Embedding model" className="flex gap-2.5">
          <ModeOption
            label="Local model"
            hint={value.localAvailable ? "On this machine · free · private" : "No local model loaded — ingest stores raw text"}
            selected={value.mode === "local"}
            disabled={value.modeLocked || saving}
            onSelect={() => onPick("local")}
          />
          <ModeOption
            label="Manthan Embeddings API"
            hint={
              value.apiAvailable
                ? "Free with your Incord sign-in · automatic local model fallback if offline"
                : "Sign in to your Incord account to auto-enable free Manthan embeddings"
            }
            selected={value.mode === "api"}
            disabled={value.modeLocked || saving}
            onSelect={() => onPick("api")}
          />
        </div>
      </Block>
      {value.pace !== null ? (
        <Row
          label="Background embedding pace"
          description="How many backlog rows a minute may be embedded in the background, so the backlog drains without taking over the machine. Search never waits on it. 0 = no limit."
        >
          <input
            className={`${INPUT} w-24`}
            inputMode="numeric"
            aria-label="Background embedding rows per minute"
            value={paceDraft}
            onChange={(e) => onPaceDraftChange(e.target.value)}
          />
          <span className="text-[12px] text-content/45">rows / minute</span>
          <button
            type="button"
            className={SECONDARY_BUTTON}
            disabled={saving || pace === null || pace === value.pace}
            onClick={onSavePace}
          >
            Save
          </button>
        </Row>
      ) : null}
      {value.pace !== null && paceDraft.trim() && pace === null ? (
        <Block>
          <span className="text-[12px] text-amber-400">
            Pace must be a whole number from 0 (no limit) to {MAX_EMBED_PACE}.
          </span>
        </Block>
      ) : null}
      {note ? (
        <Block>
          <span className="text-[12px] text-emerald-400">{note}</span>
        </Block>
      ) : null}
    </>
  );
}

function ModeOption({
  label,
  hint,
  selected,
  disabled,
  onSelect,
}: {
  label: string;
  hint: string;
  selected: boolean;
  disabled: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      disabled={disabled}
      onClick={onSelect}
      className={`min-w-0 flex-1 rounded-lg border px-3 py-2.5 text-left transition-colors disabled:cursor-default ${
        selected ? "border-accent/60 bg-accent/10" : "border-content/10 hover:border-content/25 disabled:hover:border-content/10"
      }`}
    >
      <div className="text-[13px] font-medium text-content">{label}</div>
      <div className="mt-0.5 text-[11.5px] text-content/50">{hint}</div>
    </button>
  );
}

function Dot({ tone }: { tone: "ok" | "warn" | "bad" | "off" }) {
  const color = {
    ok: "bg-emerald-500",
    warn: "bg-amber-500",
    bad: "bg-red-400",
    off: "bg-content/30",
  }[tone];
  return <span aria-hidden className={`size-2 shrink-0 rounded-full ${color}`} />;
}
