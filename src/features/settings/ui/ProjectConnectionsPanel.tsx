// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
import { ChevronDown, Globe, Lock } from "../../../shared/ui/icons";
import { SecretInput } from "../../../shared/ui/PrivateText";
import { clearError, reasonText, reportError } from "../../notifications/model/errorNotices";
import { DANGER_BUTTON, INPUT, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../../team/ui/parts";
import {
  removeProjectServer,
  saveProjectProfileLinks,
  saveProjectServer,
  type ProjectProfile,
  type ProjectServerConfig,
} from "../model/projectSecrets";

const ERROR_KEY = "settings:project-connections";

function envDisplayLabel(env: string): string {
  switch (env) {
    case "development":
      return "Development";
    case "staging":
      return "Staging";
    case "production":
      return "Production";
    default:
      return "Default";
  }
}

/**
 * Per-environment Server / SSH access block inside Settings › Secrets.
 * Host, user, port, auth type (`password` | `ssh_key`), and remote path live in `.incord/project-profile.json`
 * so agents know where the server is; the password or private key lives write-only in the OS Vault.
 */
export function ProjectServerSection({
  folder,
  activeEnv,
  server,
  onSaved,
}: {
  folder: string;
  activeEnv: string;
  server: ProjectServerConfig | null;
  onSaved: () => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [label, setLabel] = useState(server?.label ?? "");
  const [host, setHost] = useState(server?.host ?? "");
  const [user, setUser] = useState(server?.user ?? "");
  const [port, setPort] = useState(String(server?.port ?? 22));
  const [auth, setAuth] = useState<"password" | "ssh_key">(
    server?.auth === "ssh_key" ? "ssh_key" : "password",
  );
  const [remotePath, setRemotePath] = useState(server?.remote_path ?? "");
  const [credential, setCredential] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setEditing(false);
    setLabel(server?.label ?? "");
    setHost(server?.host ?? "");
    setUser(server?.user ?? "");
    setPort(String(server?.port ?? 22));
    setAuth(server?.auth === "ssh_key" ? "ssh_key" : "password");
    setRemotePath(server?.remote_path ?? "");
    setCredential("");
  }, [folder, activeEnv, server]);

  const handleSave = async () => {
    if (!host.trim()) return;
    setBusy(true);
    try {
      const parsedPort = Number.parseInt(port, 10);
      await saveProjectServer(folder, {
        env: activeEnv === "default" ? undefined : activeEnv,
        label: label.trim(),
        host: host.trim(),
        user: user.trim(),
        port: Number.isFinite(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 22,
        auth,
        remote_path: remotePath.trim(),
        ...(credential ? { credential } : {}),
      });
      setCredential("");
      setEditing(false);
      clearError(ERROR_KEY);
      await onSaved();
    } catch (reason) {
      reportError(ERROR_KEY, "Couldn't save server access", {
        say: "The server configuration or credential could not be saved.",
        details: reasonText(reason),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRemove = async () => {
    setBusy(true);
    try {
      await removeProjectServer(folder, activeEnv === "default" ? undefined : activeEnv);
      setEditing(false);
      clearError(ERROR_KEY);
      await onSaved();
    } catch (reason) {
      reportError(ERROR_KEY, "Couldn't remove server access", {
        say: "The server configuration could not be removed.",
        details: reasonText(reason),
      });
    } finally {
      setBusy(false);
    }
  };

  const authLabel = server?.auth === "ssh_key" ? "SSH Key" : "SSH Password";
  const secretVar = auth === "ssh_key" ? "SERVER_SSH_KEY" : "SERVER_SSH_PASS";

  return (
    <div
      data-secrets-server-section={activeEnv}
      className="flex flex-col gap-3 rounded-xl border border-stroke bg-content/[0.02] px-4 py-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-content">
            <Lock className="size-3.5 shrink-0 text-content/55" />
            <span>Server / SSH ({envDisplayLabel(activeEnv)})</span>
          </div>
          {server && !editing ? (
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-content/65">
              <span className="font-mono text-content/90" data-secrets-server-target>
                {server.user ? `${server.user}@${server.host}` : server.host}:{server.port || 22}
              </span>
              <span>· {authLabel}</span>
              {server.remote_path ? <span className="font-mono">· {server.remote_path}</span> : null}
              {server.has_credential ? (
                <span className="rounded bg-content/[0.05] px-1.5 py-0.5 font-mono text-[11px] text-content/55">
                  ••••••••
                </span>
              ) : (
                <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-medium text-amber-400">
                  Credential missing
                </span>
              )}
            </div>
          ) : !editing ? (
            <p className="mt-0.5 text-[12px] text-content/55">
              Save the server IP, user, and SSH password or private key so agents know how to deploy or connect without seeing the secret.
            </p>
          ) : null}
        </div>
        {!editing ? (
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              data-secrets-server-edit-btn
              className={SECONDARY_BUTTON}
              onClick={() => setEditing(true)}
            >
              {server ? "Edit server" : "Add server SSH"}
            </button>
            {server ? (
              <button
                type="button"
                data-secrets-server-remove-btn
                className={DANGER_BUTTON}
                disabled={busy}
                onClick={() => void handleRemove()}
              >
                Remove
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {editing ? (
        <form
          data-secrets-server-form
          className="flex flex-col gap-3 border-t border-stroke pt-3"
          onSubmit={(event) => {
            event.preventDefault();
            void handleSave();
          }}
        >
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_88px]">
            <label className="flex min-w-0 flex-col gap-1 text-[12px] text-content/60">
              <span>Server IP / Host</span>
              <input
                spellCheck={false}
                data-secrets-server-host
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder="62.171.168.196 or server.example.com"
                className={`${INPUT} w-full font-mono`}
              />
            </label>
            <label className="flex min-w-0 flex-col gap-1 text-[12px] text-content/60">
              <span>SSH User</span>
              <input
                spellCheck={false}
                data-secrets-server-user
                value={user}
                onChange={(e) => setUser(e.target.value)}
                placeholder="root"
                className={`${INPUT} w-full font-mono`}
              />
            </label>
            <label className="flex min-w-0 flex-col gap-1 text-[12px] text-content/60">
              <span>Port</span>
              <input
                spellCheck={false}
                data-secrets-server-port
                value={port}
                onChange={(e) => setPort(e.target.value.replace(/[^0-9]/g, ""))}
                placeholder="22"
                className={`${INPUT} w-full font-mono`}
              />
            </label>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
            <label className="flex min-w-0 flex-col gap-1 text-[12px] text-content/60">
              <span>Auth method</span>
              <select
                data-secrets-server-auth
                value={auth}
                onChange={(e) => setAuth(e.target.value === "ssh_key" ? "ssh_key" : "password")}
                className={`${INPUT} w-full`}
              >
                <option value="password">SSH Password (SERVER_SSH_PASS)</option>
                <option value="ssh_key">SSH Private Key (SERVER_SSH_KEY)</option>
              </select>
            </label>
            <label className="flex min-w-0 flex-col gap-1 text-[12px] text-content/60">
              <span>Remote path (optional)</span>
              <input
                spellCheck={false}
                data-secrets-server-path
                value={remotePath}
                onChange={(e) => setRemotePath(e.target.value)}
                placeholder="/var/www/app"
                className={`${INPUT} w-full font-mono`}
              />
            </label>
          </div>

          <label className="flex min-w-0 flex-col gap-1 text-[12px] text-content/60">
            <span>
              {auth === "ssh_key" ? "SSH Private Key" : "SSH Password"} — saved write-only in Vault as{" "}
              <code className="font-mono text-content/80">{secretVar}</code>
              {server?.has_credential ? " (leave blank to keep current)" : ""}
            </span>
            {auth === "ssh_key" ? (
              <textarea
                rows={3}
                spellCheck={false}
                autoComplete="off"
                data-secrets-server-credential
                value={credential}
                onChange={(e) => setCredential(e.target.value)}
                placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                className={`${INPUT} min-h-[76px] w-full py-2 font-mono text-[11.5px]`}
              />
            ) : (
              <SecretInput
                revealLabel="server password"
                autoComplete="off"
                spellCheck={false}
                data-secrets-server-credential
                value={credential}
                onChange={(e) => setCredential(e.target.value)}
                placeholder={server?.has_credential ? "Leave blank to keep saved password" : "Paste server SSH password"}
                className={`${INPUT} w-full`}
              />
            )}
          </label>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              className={SECONDARY_BUTTON}
              onClick={() => setEditing(false)}
            >
              Cancel
            </button>
            <button
              type="submit"
              data-secrets-server-save-btn
              className={PRIMARY_BUTTON}
              disabled={busy || !host.trim()}
            >
              {busy ? "Saving…" : "Save server"}
            </button>
          </div>
        </form>
      ) : null}
    </div>
  );
}

/**
 * Compact per-project links & key commands block (GitHub URL, live/staging/dev URLs, build/test/deploy cmds).
 * Stored in `.incord/project-profile.json` and auto-injected into agent sessions so agents never guess.
 */
export function ProjectLinksSection({
  folder,
  profile,
  onSaved,
}: {
  folder: string;
  profile: ProjectProfile | null;
  onSaved: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [githubUrl, setGithubUrl] = useState(profile?.github_url ?? "");
  const [liveUrl, setLiveUrl] = useState(profile?.live_url ?? "");
  const [stagingUrl, setStagingUrl] = useState(profile?.staging_url ?? "");
  const [devUrl, setDevUrl] = useState(profile?.dev_url ?? "");
  const [buildCmd, setBuildCmd] = useState(profile?.build_cmd ?? "");
  const [testCmd, setTestCmd] = useState(profile?.test_cmd ?? "");
  const [deployCmd, setDeployCmd] = useState(profile?.deploy_cmd ?? "");
  const [busy, setBusy] = useState(false);
  const [savedNote, setSavedNote] = useState(false);

  useEffect(() => {
    setGithubUrl(profile?.github_url ?? "");
    setLiveUrl(profile?.live_url ?? "");
    setStagingUrl(profile?.staging_url ?? "");
    setDevUrl(profile?.dev_url ?? "");
    setBuildCmd(profile?.build_cmd ?? "");
    setTestCmd(profile?.test_cmd ?? "");
    setDeployCmd(profile?.deploy_cmd ?? "");
    setSavedNote(false);
  }, [folder, profile]);

  const handleSave = async () => {
    setBusy(true);
    setSavedNote(false);
    try {
      await saveProjectProfileLinks(folder, {
        github_url: githubUrl.trim(),
        live_url: liveUrl.trim(),
        staging_url: stagingUrl.trim(),
        dev_url: devUrl.trim(),
        build_cmd: buildCmd.trim(),
        test_cmd: testCmd.trim(),
        deploy_cmd: deployCmd.trim(),
      });
      setSavedNote(true);
      clearError(ERROR_KEY);
      await onSaved();
    } catch (reason) {
      reportError(ERROR_KEY, "Couldn't save project links", {
        say: "Project links and commands could not be saved.",
        details: reasonText(reason),
      });
    } finally {
      setBusy(false);
    }
  };

  const summaryBits = [
    githubUrl ? githubUrl.replace(/^https?:\/\//, "") : "",
    liveUrl ? liveUrl.replace(/^https?:\/\//, "") : "",
  ].filter(Boolean);

  return (
    <div
      data-secrets-links-section
      className="flex flex-col gap-3 rounded-xl border border-stroke bg-content/[0.02] px-4 py-3"
    >
      <button
        type="button"
        data-secrets-links-toggle
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full cursor-pointer items-center justify-between gap-2 text-left"
      >
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-content">
            <Globe className="size-3.5 shrink-0 text-content/55" />
            <span>Project links &amp; commands</span>
          </div>
          {!open ? (
            <p className="mt-0.5 truncate text-[12px] text-content/55">
              {summaryBits.length > 0
                ? summaryBits.join(" · ")
                : "GitHub repo, live/staging/dev URLs, and build/test/deploy commands shared with agents."}
            </p>
          ) : null}
        </div>
        <ChevronDown
          className={`size-4 shrink-0 text-content/50 transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>

      {open ? (
        <form
          data-secrets-links-form
          className="flex flex-col gap-3 border-t border-stroke pt-3"
          onSubmit={(event) => {
            event.preventDefault();
            void handleSave();
          }}
        >
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <label className="flex min-w-0 flex-col gap-1 text-[12px] text-content/60">
              <span>GitHub / Git repo URL</span>
              <input
                spellCheck={false}
                data-secrets-link-github
                value={githubUrl}
                onChange={(e) => setGithubUrl(e.target.value)}
                placeholder="https://github.com/org/repo"
                className={`${INPUT} w-full font-mono`}
              />
            </label>
            <label className="flex min-w-0 flex-col gap-1 text-[12px] text-content/60">
              <span>Live / Production URL</span>
              <input
                spellCheck={false}
                data-secrets-link-live
                value={liveUrl}
                onChange={(e) => setLiveUrl(e.target.value)}
                placeholder="https://app.example.com"
                className={`${INPUT} w-full font-mono`}
              />
            </label>
            <label className="flex min-w-0 flex-col gap-1 text-[12px] text-content/60">
              <span>Staging URL</span>
              <input
                spellCheck={false}
                data-secrets-link-staging
                value={stagingUrl}
                onChange={(e) => setStagingUrl(e.target.value)}
                placeholder="https://staging.example.com"
                className={`${INPUT} w-full font-mono`}
              />
            </label>
            <label className="flex min-w-0 flex-col gap-1 text-[12px] text-content/60">
              <span>Local Dev URL</span>
              <input
                spellCheck={false}
                data-secrets-link-dev
                value={devUrl}
                onChange={(e) => setDevUrl(e.target.value)}
                placeholder="http://localhost:5173"
                className={`${INPUT} w-full font-mono`}
              />
            </label>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            <label className="flex min-w-0 flex-col gap-1 text-[12px] text-content/60">
              <span>Build command</span>
              <input
                spellCheck={false}
                data-secrets-cmd-build
                value={buildCmd}
                onChange={(e) => setBuildCmd(e.target.value)}
                placeholder="npm run build"
                className={`${INPUT} w-full font-mono`}
              />
            </label>
            <label className="flex min-w-0 flex-col gap-1 text-[12px] text-content/60">
              <span>Test command</span>
              <input
                spellCheck={false}
                data-secrets-cmd-test
                value={testCmd}
                onChange={(e) => setTestCmd(e.target.value)}
                placeholder="npm test"
                className={`${INPUT} w-full font-mono`}
              />
            </label>
            <label className="flex min-w-0 flex-col gap-1 text-[12px] text-content/60">
              <span>Deploy command</span>
              <input
                spellCheck={false}
                data-secrets-cmd-deploy
                value={deployCmd}
                onChange={(e) => setDeployCmd(e.target.value)}
                placeholder="bash scripts/deploy.sh"
                className={`${INPUT} w-full font-mono`}
              />
            </label>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-[11.5px] text-content/55">
              {savedNote ? "Saved — shared with agents at session start." : "Non-secret metadata only; saved in .incord/project-profile.json."}
            </span>
            <button
              type="submit"
              data-secrets-links-save-btn
              className={PRIMARY_BUTTON}
              disabled={busy}
            >
              {busy ? "Saving…" : "Save links"}
            </button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
