// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Check, Copy, ExternalLink, Github, LoaderCircle } from "../../../../shared/ui/icons";
import { PrivateText, SecretInput } from "../../../../shared/ui/PrivateText";
import { copyText } from "../../../../platform/tauri/clipboard";
import {
  disconnectGithub,
  fetchGithubStatus,
  pollGithubSignin,
  saveGithubToken,
  startGithubSignin,
  type GithubCode,
  type GithubStatus,
} from "../../../memory/model/githubSignin";
import { reasonText } from "../../../notifications/model/errorNotices";
import { ACTION_FILLED, ACTION_OUTLINE, SectionTitle } from "./panelParts";

/** The shortest wait between two asks of GitHub, whatever interval it gave: the engine keeps to GitHub's own. */
const MIN_POLL_MS = 1000;
/** How long "Copied" stays on the button. */
const COPIED_MS = 2000;

function pollTerminalNote(answer: Exclude<Awaited<ReturnType<typeof pollGithubSignin>>, { status: "pending" }>): string | null {
  if (answer.status === "connected") return null;
  if (answer.status === "expired") return "The code ran out before it was entered. Try again.";
  if (answer.status === "denied") return "GitHub sign-in was cancelled. Try again.";
  return answer.reason;
}

function useGithubConnectState() {
  const [status, setStatus] = useState<GithubStatus | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  /** The code the user is typing at GitHub, while a sign-in waits. */
  const [code, setCode] = useState<GithubCode | null>(null);
  /** Milliseconds until the next ask of GitHub, and how many asks were made (so each re-arms the timer). */
  const [pollMs, setPollMs] = useState(MIN_POLL_MS);
  const [round, setRound] = useState(0);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [tokenOpen, setTokenOpen] = useState(false);
  const [tokenInput, setTokenInput] = useState("");
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    try {
      const next = await fetchGithubStatus();
      if (!alive.current) return;
      setStatus(next);
      // A page that reloads while a sign-in waits shows its code again and goes on asking.
      if (next.signin) {
        setCode((now) => now ?? next.signin);
        setPollMs(Math.max(MIN_POLL_MS, next.signin.interval * 1000));
      }
    } catch {
      if (alive.current) setUnavailable(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!code) return;
    const timer = setTimeout(async () => {
      try {
        const answer = await pollGithubSignin();
        if (!alive.current) return;
        if (answer.status === "pending") {
          setPollMs(Math.max(MIN_POLL_MS, answer.interval * 1000));
          setRound((n) => n + 1);
          return;
        }
        setCode(null);
        setNote(pollTerminalNote(answer));
        if (answer.status === "connected") await load();
      } catch (reason) {
        if (!alive.current) return;
        setCode(null);
        setNote(reasonText(reason));
      }
    }, pollMs);
    return () => clearTimeout(timer);
  }, [code, pollMs, round, load]);

  return {
    status,
    unavailable,
    code,
    setCode,
    setPollMs,
    setRound,
    note,
    setNote,
    busy,
    setBusy,
    copied,
    setCopied,
    tokenOpen,
    setTokenOpen,
    tokenInput,
    setTokenInput,
    alive,
    load,
  };
}

/**
 * Settings › Auditor › GitHub: "Connect GitHub". The user signs in to the Incord GitHub App as themselves with
 * GitHub's device flow: the button asks the engine for a code, the page shows it BIG with Copy, opens GitHub's
 * verification page in the browser and asks the engine every few seconds until it says connected, then shows
 * "Connected as @login" and Disconnect. The sign-in stays in the engine on this computer (`model/githubSignin.ts`).
 * Below it, a line to install the app on the user's repositories, because the auditor's issues and Insi's draft
 * pull requests are made on the user's behalf only where it is installed.
 *
 * Shown inside the auditor's editor (`AuditorEditor.tsx`); nothing is shown against an engine without GitHub sign-in.
 */
export function GithubConnect() {
  const s = useGithubConnectState();

  const runBusy = async (work: () => Promise<void>) => {
    s.setBusy(true);
    s.setNote(null);
    try {
      await work();
    } catch (reason) {
      if (s.alive.current) s.setNote(reasonText(reason));
    } finally {
      if (s.alive.current) s.setBusy(false);
    }
  };

  const connect = () =>
    runBusy(async () => {
      const started = await startGithubSignin();
      if (!s.alive.current) return;
      s.setCode(started);
      s.setPollMs(Math.max(MIN_POLL_MS, started.interval * 1000));
      s.setRound((n) => n + 1);
      // GitHub's page opens by itself; the button beside the code opens it again.
      void Promise.resolve(openUrl(started.verificationUri)).catch(() => undefined);
    });

  const disconnect = () =>
    runBusy(async () => {
      await disconnectGithub();
      s.setCode(null);
      await s.load();
    });

  const copy = async () => {
    if (!s.code) return;
    try {
      await copyText(s.code.userCode);
      s.setCopied(true);
      setTimeout(() => {
        if (s.alive.current) s.setCopied(false);
      }, COPIED_MS);
    } catch {
      s.setNote("Couldn't copy the code: select it and copy it by hand.");
    }
  };

  const submitToken = () =>
    runBusy(async () => {
      await saveGithubToken(s.tokenInput);
      if (!s.alive.current) return;
      s.setTokenInput("");
      s.setTokenOpen(false);
      await s.load();
    });

  if (s.unavailable || !s.status) return null;

  const installUrl = s.status.installUrl;
  return (
    <section aria-label="GitHub">
      <SectionTitle>GitHub</SectionTitle>
      <div className="mt-3 rounded-md border border-content/10 px-4 py-2.5 text-[12px]">
        <GithubConnectBody
          status={s.status}
          code={s.code}
          busy={s.busy}
          copied={s.copied}
          tokenOpen={s.tokenOpen}
          tokenInput={s.tokenInput}
          onToggleToken={() => s.setTokenOpen((v) => !v)}
          onTokenChange={s.setTokenInput}
          onSubmitToken={() => void submitToken()}
          onConnect={() => void connect()}
          onDisconnect={() => void disconnect()}
          onCopy={() => void copy()}
        />
        {s.note ? (
          <p role="status" className="mt-2 text-[11px] text-amber-300">
            {s.note}
          </p>
        ) : null}
        {s.status.error ? <p className="mt-2 text-[11px] text-amber-300">{s.status.error}</p> : null}
      </div>
      <p className="mt-2 px-1 text-[11px] text-content/35">
        Issues and pull requests are made only where the Incord GitHub App is installed.{" "}
        {installUrl ? (
          <button type="button" className="underline hover:text-content/60" onClick={() => void openUrl(installUrl)}>
            Install incordai on your repositories
          </button>
        ) : (
          "Install incordai on your repositories (the link appears once the engine knows the app)."
        )}
      </p>
    </section>
  );
}

function GithubConnectBody({
  status,
  code,
  busy,
  copied,
  tokenOpen,
  tokenInput,
  onToggleToken,
  onTokenChange,
  onSubmitToken,
  onConnect,
  onDisconnect,
  onCopy,
}: {
  status: GithubStatus;
  code: GithubCode | null;
  busy: boolean;
  copied: boolean;
  tokenOpen: boolean;
  tokenInput: string;
  onToggleToken: () => void;
  onTokenChange: (next: string) => void;
  onSubmitToken: () => void;
  onConnect: () => void;
  onDisconnect: () => void;
  onCopy: () => void;
}) {
  if (status.connected) {
    const sourceBadge =
      status.source === "gh_cli" ? " · via GitHub CLI" : status.source === "connector" ? " · via Connectors" : "";
    return (
      <div className="flex items-center justify-between gap-4">
        <span className="flex min-w-0 items-center gap-2 text-content/75">
          <Github className="size-3.5 shrink-0 text-content/55" strokeWidth={1.75} />
          <span className="inline-flex min-w-0 items-center gap-1 truncate">
            <span>Connected as </span>
            <PrivateText
              value={`@${status.login ?? "unknown"}`}
              label="GitHub account"
              showEye
              className="font-medium text-content"
            />
            {sourceBadge ? <span className="text-content/45">{sourceBadge}</span> : null}
          </span>
        </span>
        {status.source !== "gh_cli" && status.source !== "env" ? (
          <button type="button" className={ACTION_OUTLINE} disabled={busy} onClick={onDisconnect}>
            Disconnect
          </button>
        ) : null}
      </div>
    );
  }
  if (!status.clientIdSet) {
    return (
      <div className="flex flex-col gap-2">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-2">
            <Github className="mt-0.5 size-3.5 shrink-0 text-content/45" strokeWidth={1.75} />
            <span className="min-w-0 text-content/55">
              GitHub isn't set up in this engine: it has no GitHub App client id (set github_client_id in the auditor's
              settings, or [github] client_id in the engine's config file), or connect with a personal access token.
            </span>
          </div>
          <button type="button" className={ACTION_OUTLINE} onClick={onToggleToken}>
            Use token
          </button>
        </div>
        {tokenOpen ? (
          <GithubTokenForm value={tokenInput} busy={busy} onChange={onTokenChange} onSubmit={onSubmitToken} />
        ) : null}
      </div>
    );
  }
  if (code) {
    return <GithubDeviceCodeView code={code} copied={copied} onCopy={onCopy} />;
  }
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-4">
        <span className="min-w-0">
          <span className="block text-content/75">Connect GitHub</span>
          <span className="mt-0.5 block text-[11px] leading-snug text-content/40">
            One connection shared across Connectors, Research, Inbox, Auditor issues, and Insi draft pull requests.
            Sign in with GitHub, a personal token, or `gh auth login`.
          </span>
        </span>
        <div className="flex shrink-0 items-center gap-2">
          <button type="button" className={ACTION_OUTLINE} disabled={busy} onClick={onToggleToken}>
            Use token
          </button>
          <button type="button" className={ACTION_FILLED} disabled={busy} onClick={onConnect}>
            {busy ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
            Connect GitHub
          </button>
        </div>
      </div>
      {tokenOpen ? (
        <GithubTokenForm value={tokenInput} busy={busy} onChange={onTokenChange} onSubmit={onSubmitToken} />
      ) : null}
    </div>
  );
}

function GithubDeviceCodeView({
  code,
  copied,
  onCopy,
}: {
  code: GithubCode;
  copied: boolean;
  onCopy: () => void;
}) {
  return (
    <div className="flex flex-col gap-2.5">
      <p className="text-content/60">
        Enter this code at GitHub to connect. This page goes on by itself once you have.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <span
          aria-label="GitHub code"
          className="select-text rounded-md border border-content/10 bg-content/[0.04] px-3 py-1.5 font-mono text-[22px] font-semibold tracking-[0.18em] text-content"
        >
          {code.userCode}
        </span>
        <button type="button" className={ACTION_OUTLINE} onClick={onCopy}>
          {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
          {copied ? "Copied" : "Copy"}
        </button>
        <button type="button" className={ACTION_OUTLINE} onClick={() => void openUrl(code.verificationUri)}>
          <ExternalLink className="size-3.5" />
          Open GitHub
        </button>
      </div>
      <span className="flex items-center gap-1.5 text-[11px] text-content/40">
        <LoaderCircle className="size-3 animate-spin" />
        Waiting for you to enter the code at {code.verificationUri.replace(/^https?:\/\//, "")}…
      </span>
    </div>
  );
}

function GithubTokenForm({
  value,
  busy,
  onChange,
  onSubmit,
}: {
  value: string;
  busy: boolean;
  onChange: (next: string) => void;
  onSubmit: () => void;
}) {
  return (
    <div className="flex items-center gap-2 pt-1">
      <SecretInput
        revealLabel="GitHub token"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="ghp_… or github_pat_…"
        aria-label="GitHub personal access token"
        wrapperClassName="min-w-0 flex-1"
        className="h-7 w-full min-w-0 rounded-md border border-content/15 bg-transparent px-2.5 font-mono text-[12px] text-content outline-none focus:border-content/35"
      />
      <button type="button" className={ACTION_FILLED} disabled={busy || !value.trim()} onClick={onSubmit}>
        Save token
      </button>
    </div>
  );
}
