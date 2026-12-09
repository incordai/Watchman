// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowLeft,
  Check,
  Database,
  Discord,
  Facebook,
  Github,
  Instagram,
  Linkedin,
  LogIn,
  Mail,
  Reddit,
  Telegram,
  Tiktok,
  Whatsapp,
  XLogo,
  Youtube,
} from "../../../shared/ui/icons";
import { Modal } from "../../../shared/ui/Modal";
import { SecretInput } from "../../../shared/ui/PrivateText";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { clearError, reasonText, reportError } from "../../notifications/model/errorNotices";
import { INPUT, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../../team/ui/parts";
import { connectorLimits } from "../model/connectorLimits";
import {
  ACCOUNT_RISK_NOTE,
  CONNECTOR_KINDS,
  DEFAULT_PORTS,
  EMAIL_PROVIDERS,
  blankDraft,
  connectorKind,
  createConnector,
  draftProblem,
  isSocialDraft,
  type ConnectorDraft,
  type ConnectorKind,
  type DatabaseDraft,
  type DbType,
  type DiscordDraft,
  type EmailDraft,
  type EmailProvider,
  type GithubDraft,
  type SessionDraft,
} from "../model/connectors";
import { DEFAULT_PORT, type AgentMailDraft, type ServerDraft } from "../model/agentMail";
import {
  closeSocialLogin,
  forgetSocialLogin,
  listLoginBrowsers,
  openSocialLogin,
  preferredLoginBrowser,
  setPreferredLoginBrowser,
  socialLoginSignedIn,
  socialProfileId,
  type LoginBrowserOption,
  type SocialSite,
} from "../model/socialLogin";

export const CONNECTOR_ICONS: Record<ConnectorKind, typeof Mail> = {
  database: Database,
  email: Mail,
  agent_mail: Mail,
  github: Github,
  discord: Discord,
  x: XLogo,
  linkedin: Linkedin,
  youtube: Youtube,
  instagram: Instagram,
  facebook: Facebook,
  tiktok: Tiktok,
  reddit: Reddit,
  whatsapp: Whatsapp,
  telegram: Telegram,
  gmail_web: Mail,
};

const ERROR_KEY = "connectors:add";

/**
 * Adds a connector: first what it is, then how to sign in to it. Which
 * companies and agents use it is chosen where they are set up.
 */
function ConnectorKindGrid({ onPick }: { onPick: (kind: ConnectorKind) => void }) {
  return (
    <div className="grid grid-cols-2 gap-2">
      {CONNECTOR_KINDS.map((kind) => {
        const Icon = CONNECTOR_ICONS[kind.id];
        return (
          <button
            key={kind.id}
            type="button"
            onClick={() => onPick(kind.id)}
            className="flex items-start gap-2.5 rounded-lg border border-content/10 px-3 py-2.5 text-left hover:border-content/25 hover:bg-content/5"
          >
            <Icon className="mt-0.5 size-4 shrink-0 text-content/70" strokeWidth={1.75} />
            <span className="min-w-0">
              <span className="block text-[12.5px] font-medium text-content">{kind.label}</span>
              <span className="block text-[11.5px] leading-snug text-content/55">{kind.description}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

function ConnectorDraftFields({
  draft,
  setDraft,
}: {
  draft: ConnectorDraft;
  setDraft: (next: ConnectorDraft) => void;
}) {
  if (draft.kind === "database") {
    return <DatabaseForm value={draft.value} onChange={(value) => setDraft({ kind: "database", value })} />;
  }
  if (draft.kind === "email") {
    return <EmailForm value={draft.value} onChange={(value) => setDraft({ kind: "email", value })} />;
  }
  if (draft.kind === "agent_mail") {
    return <AgentMailForm value={draft.value} onChange={(value) => setDraft({ kind: "agent_mail", value })} />;
  }
  if (draft.kind === "github") {
    return <GithubForm value={draft.value} onChange={(value) => setDraft({ kind: "github", value })} />;
  }
  if (draft.kind === "discord") {
    return <DiscordForm value={draft.value} onChange={(value) => setDraft({ kind: "discord", value })} />;
  }
  return (
    <SessionForm
      site={draft.kind}
      value={draft.value}
      onChange={(value) => setDraft({ kind: draft.kind as SocialSite, value })}
    />
  );
}

export function ConnectorDialog({ onClose, onAdded }: { onClose: () => void; onAdded: () => void }) {
  const [draft, setDraft] = useState<ConnectorDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const unsavedProfile = useRef<{ site: SocialSite; profile: string } | null>(null);

  const problem = draft ? draftProblem(draft) : "Choose a source.";

  const discardUnsavedProfile = () => {
    const leftover = unsavedProfile.current;
    if (leftover) void forgetSocialLogin(leftover.site, leftover.profile).catch(() => undefined);
    unsavedProfile.current = null;
  };

  const pick = (kind: ConnectorKind) => {
    const next = blankDraft(kind);
    if (isSocialDraft(next)) {
      const profile = socialProfileId("conn", next.kind, Math.random().toString(36).slice(2, 10));
      next.value = { ...next.value, profile };
      unsavedProfile.current = { site: next.kind, profile };
    }
    setDraft(next);
  };

  const close = () => {
    discardUnsavedProfile();
    onClose();
  };

  const save = async () => {
    if (!draft || problem) return;
    setBusy(true);
    try {
      await createConnector(draft);
      clearError(ERROR_KEY);
      if (isSocialDraft(draft) && draft.value.way === "api") discardUnsavedProfile();
      else unsavedProfile.current = null;
      onAdded();
      onClose();
    } catch (reason) {
      reportError(ERROR_KEY, "Couldn't add the data source", {
        say: "The data source was not added. Try again in a moment.",
        details: reasonText(reason),
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={draft ? `Connect ${connectorKind(draft.kind).label}` : "Add a connector"}
      description="Sign in once here; companies and agents then choose to use it. Everything stays on this machine."
      size="md"
      fitViewport
      onClose={close}
    >
      <div className="space-y-4 px-5 pb-5">
        {!draft ? (
          <ConnectorKindGrid onPick={pick} />
        ) : (
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <ConnectorDraftFields draft={draft} setDraft={setDraft} />
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                className={SECONDARY_BUTTON}
                onClick={() => {
                  discardUnsavedProfile();
                  setDraft(null);
                }}
              >
                <ArrowLeft className="size-3.5" />
                Back
              </button>
              <div className="flex items-center gap-2">
                {problem ? <span className="text-[11.5px] text-content/45">{problem}</span> : null}
                <button type="submit" className={PRIMARY_BUTTON} disabled={busy || !!problem}>
                  {busy ? "Connecting…" : "Connect"}
                </button>
              </div>
            </div>
          </form>
        )}
      </div>
    </Modal>
  );
}

function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block min-w-0">
      <span className="block pb-1.5 text-[12px] font-medium text-content/70">
        {label} {hint ? <span className="font-normal text-content/40">{hint}</span> : null}
      </span>
      {children}
    </label>
  );
}

const DB_OPTIONS = [
  { value: "sqlite", label: "SQLite" },
  { value: "postgres", label: "Postgres" },
  { value: "mysql", label: "MySQL" },
] as const;

function DatabaseForm({ value, onChange }: { value: DatabaseDraft; onChange: (value: DatabaseDraft) => void }) {
  const set = <K extends keyof DatabaseDraft>(key: K, next: DatabaseDraft[K]) => onChange({ ...value, [key]: next });
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-[140px_1fr] gap-3">
        <Field label="Database">
          <SearchableSelect
            label="Database"
            searchable={false}
            value={value.dbType}
            options={DB_OPTIONS}
            onChange={(next) => set("dbType", next as DbType)}
          />
        </Field>
        {value.dbType === "sqlite" ? (
          <Field label="File">
            <SecretInput
              alwaysMask={false}
              revealLabel="database path"
              value={value.path}
              onChange={(e) => set("path", e.target.value)}
              placeholder="Path to a .db file"
              className={INPUT}
            />
          </Field>
        ) : (
          <Field label="Host">
            <SecretInput
              alwaysMask={false}
              revealLabel="database host"
              value={value.host}
              onChange={(e) => set("host", e.target.value)}
              placeholder="db.example.com"
              className={INPUT}
            />
          </Field>
        )}
      </div>
      {value.dbType !== "sqlite" ? (
        <>
          <div className="grid grid-cols-[1fr_100px] gap-3">
            <Field label="Database name">
              <input value={value.database} onChange={(e) => set("database", e.target.value)} className={INPUT} />
            </Field>
            <Field label="Port">
              <input value={value.port} onChange={(e) => set("port", e.target.value)} placeholder={DEFAULT_PORTS[value.dbType]} className={INPUT} />
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Username">
              <SecretInput
                alwaysMask={false}
                revealLabel="username"
                value={value.username}
                onChange={(e) => set("username", e.target.value)}
                autoComplete="off"
                className={INPUT}
              />
            </Field>
            <Field label="Password">
              <SecretInput
                alwaysMask={true}
                revealLabel="password"
                value={value.password}
                onChange={(e) => set("password", e.target.value)}
                autoComplete="new-password"
                className={INPUT}
              />
            </Field>
          </div>
        </>
      ) : null}
      <details className="text-[12px] text-content/60">
        <summary className="cursor-pointer select-none">What to read (optional — every table by default)</summary>
        <div className="mt-3 space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <input value={value.table} onChange={(e) => set("table", e.target.value)} placeholder="Table — blank = every table" className={INPUT} />
            <input value={value.pkColumn} onChange={(e) => set("pkColumn", e.target.value)} placeholder="Primary key — blank = detected" className={INPUT} />
          </div>
          <input value={value.query} onChange={(e) => set("query", e.target.value)} placeholder="…or a SELECT query (overrides the table)" className={INPUT} />
          <div className="grid grid-cols-2 gap-3">
            <input
              value={value.cursorColumn}
              onChange={(e) => set("cursorColumn", e.target.value)}
              placeholder="Cursor column (new rows only)"
              className={INPUT}
            />
            <input value={value.titleColumn} onChange={(e) => set("titleColumn", e.target.value)} placeholder="Title column" className={INPUT} />
          </div>
        </div>
      </details>
    </div>
  );
}

function EmailForm({ value, onChange }: { value: EmailDraft; onChange: (value: EmailDraft) => void }) {
  const set = <K extends keyof EmailDraft>(key: K, next: EmailDraft[K]) => onChange({ ...value, [key]: next });
  const provider = EMAIL_PROVIDERS.find((p) => p.id === value.provider)!;
  return (
    <div className="space-y-3">
      <Field label="Provider">
        <SearchableSelect
          label="Provider"
          searchable={false}
          value={value.provider}
          options={EMAIL_PROVIDERS.map((p) => ({ value: p.id, label: p.label }))}
          onChange={(next) => set("provider", next as EmailProvider)}
        />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Email address">
          <SecretInput
            revealedType="email"
            alwaysMask={false}
            revealLabel="email address"
            value={value.address}
            onChange={(e) => set("address", e.target.value)}
            placeholder="you@example.com"
            autoComplete="off"
            className={INPUT}
          />
        </Field>
        <Field label="App password">
          <SecretInput
            alwaysMask={true}
            revealLabel="app password"
            value={value.appPassword}
            onChange={(e) => set("appPassword", e.target.value)}
            autoComplete="new-password"
            className={INPUT}
          />
        </Field>
      </div>
      {value.provider === "other" ? (
        <div className="grid grid-cols-[1fr_100px] gap-3">
          <Field label="IMAP server">
            <SecretInput
              alwaysMask={false}
              revealLabel="IMAP server"
              value={value.host}
              onChange={(e) => set("host", e.target.value)}
              placeholder="imap.example.com"
              className={INPUT}
            />
          </Field>
          <Field label="Port">
            <input value={value.port} onChange={(e) => set("port", e.target.value)} className={INPUT} />
          </Field>
        </div>
      ) : null}
      <Field label="Folder" hint="(optional — the inbox by default)">
        <input value={value.folder} onChange={(e) => set("folder", e.target.value)} placeholder="INBOX" className={INPUT} />
      </Field>
      <p className="text-[11.5px] leading-relaxed text-content/50">
        Use an app password, not your normal one. {provider.appPasswordHelp} Outlook and Microsoft 365 need a Microsoft
        sign-in, which isn't here yet.
      </p>
    </div>
  );
}

/** Email for agents: the owner's mail server (SMTP to send, IMAP to read) or Resend. Its addresses are set on its row afterwards. */
function MailServerSideFieldset({
  name,
  title,
  server,
  setServer,
}: {
  name: "smtp" | "imap";
  title: string;
  server: ServerDraft;
  setServer: (next: Partial<ServerDraft>) => void;
}) {
  const host = name === "smtp" ? ("smtpHost" as const) : ("imapHost" as const);
  const port = name === "smtp" ? ("smtpPort" as const) : ("imapPort" as const);
  const security = name === "smtp" ? ("smtpSecurity" as const) : ("imapSecurity" as const);
  const user = name === "smtp" ? ("smtpUser" as const) : ("imapUser" as const);
  const password = name === "smtp" ? ("smtpPassword" as const) : ("imapPassword" as const);
  const text = (key: typeof host | typeof port | typeof user | typeof password, next: string) =>
    setServer({ [key]: next } as Partial<ServerDraft>);
  return (
    <fieldset className="space-y-2.5 rounded-lg border border-content/10 p-3">
      <legend className="px-1 text-[12px] font-medium text-content/70">{title}</legend>
      <div className="grid grid-cols-[1fr_90px] gap-3">
        <Field label="Server">
          <SecretInput
            alwaysMask={false}
            revealLabel={`${title} server`}
            value={server[host]}
            onChange={(e) => text(host, e.target.value)}
            placeholder={`${name}.example.com`}
            spellCheck={false}
            className={INPUT}
          />
        </Field>
        <Field label="Port">
          <input value={server[port]} onChange={(e) => text(port, e.target.value)} className={INPUT} />
        </Field>
      </div>
      <div role="radiogroup" aria-label={`${title} security`} className="flex gap-1.5">
        {(["tls", "starttls"] as const).map((option) => (
          <button
            key={option}
            type="button"
            role="radio"
            aria-checked={server[security] === option}
            onClick={() => setServer({ [security]: option, [port]: DEFAULT_PORT[name][option] } as Partial<ServerDraft>)}
            className={server[security] === option ? PRIMARY_BUTTON : SECONDARY_BUTTON}
          >
            {option === "tls" ? "TLS" : "STARTTLS"}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label="User">
          <SecretInput
            alwaysMask={false}
            revealLabel={`${title} user`}
            value={server[user]}
            onChange={(e) => text(user, e.target.value)}
            autoComplete="off"
            spellCheck={false}
            className={INPUT}
          />
        </Field>
        <Field label="Password">
          <SecretInput
            alwaysMask={true}
            revealLabel={`${title} password`}
            value={server[password]}
            onChange={(e) => text(password, e.target.value)}
            autoComplete="new-password"
            className={INPUT}
          />
        </Field>
      </div>
    </fieldset>
  );
}

function ResendMailFields({ value, onChange }: { value: AgentMailDraft; onChange: (value: AgentMailDraft) => void }) {
  return (
    <>
      <Field label="API key">
        <SecretInput
          alwaysMask={true}
          revealLabel="Resend API key"
          value={value.resend.apiKey}
          onChange={(e) => onChange({ ...value, resend: { ...value.resend, apiKey: e.target.value } })}
          placeholder="re_…"
          autoComplete="new-password"
          spellCheck={false}
          className={INPUT}
        />
      </Field>
      <Field label="Receiving domain">
        <SecretInput
          alwaysMask={false}
          revealLabel="receiving domain"
          value={value.resend.domain}
          onChange={(e) => onChange({ ...value, resend: { ...value.resend, domain: e.target.value } })}
          placeholder="abc123.resend.app"
          spellCheck={false}
          className={INPUT}
        />
      </Field>
      <Field label="Your Resend account's email" hint="(optional, for the test message)">
        <SecretInput
          revealedType="email"
          alwaysMask={false}
          revealLabel="Resend account email"
          value={value.resend.accountEmail}
          onChange={(e) => onChange({ ...value, resend: { ...value.resend, accountEmail: e.target.value } })}
          placeholder="you@example.com"
          spellCheck={false}
          className={INPUT}
        />
      </Field>
      <p className="text-[11.5px] leading-relaxed text-content/50">
        Use a key with full access: a send-only key cannot read mail. The receiving domain is on Resend's Emails page under
        Receiving. Until you verify a domain of your own, Resend sends only to your account's email. Resend keeps received
        mail for 30 days.
      </p>
    </>
  );
}

function AgentMailForm({ value, onChange }: { value: AgentMailDraft; onChange: (value: AgentMailDraft) => void }) {
  const server = value.server;
  const setServer = (next: Partial<ServerDraft>) => onChange({ ...value, server: { ...server, ...next } });
  return (
    <div className="space-y-3">
      <div role="radiogroup" aria-label="Which mail service" className="flex gap-2">
        {(["server", "resend"] as const).map((way) => (
          <button key={way} type="button" role="radio" aria-checked={value.way === way} onClick={() => onChange({ ...value, way })} className={value.way === way ? PRIMARY_BUTTON : SECONDARY_BUTTON}>
            {way === "server" ? "My mail server" : "Resend"}
          </button>
        ))}
      </div>
      {value.way === "server" ? (
        <>
          <Field label="Mailbox address">
            <SecretInput
              revealedType="email"
              alwaysMask={false}
              revealLabel="mailbox address"
              value={server.address}
              onChange={(e) => setServer({ address: e.target.value })}
              placeholder="you@example.com"
              spellCheck={false}
              className={INPUT}
            />
          </Field>
          <MailServerSideFieldset name="smtp" title="Sending (SMTP)" server={server} setServer={setServer} />
          <MailServerSideFieldset name="imap" title="Receiving (IMAP)" server={server} setServer={setServer} />
          <Field label="Folder" hint="(optional, the inbox by default)">
            <input value={server.folder} onChange={(e) => setServer({ folder: e.target.value })} placeholder="INBOX" className={INPUT} />
          </Field>
          <p className="text-[11.5px] leading-relaxed text-content/50">
            Any provider: the details are in its mail app settings. Use an app password where your provider has one. Agents' test
            inboxes are + addresses of this mailbox (you+tag@…), so the server must accept them.
          </p>
        </>
      ) : (
        <ResendMailFields value={value} onChange={onChange} />
      )}
      <p className="text-[11.5px] leading-relaxed text-content/50">Kept in your system's credential store on this machine, never shown again.</p>
    </div>
  );
}

function GithubForm({ value, onChange }: { value: GithubDraft; onChange: (value: GithubDraft) => void }) {
  return (
    <div className="space-y-3">
      <Field label="Personal access token">
        <SecretInput
          alwaysMask={true}
          revealLabel="personal access token"
          value={value.token}
          onChange={(e) => onChange({ ...value, token: e.target.value })}
          placeholder="github_pat_…"
          autoComplete="new-password"
          className={INPUT}
        />
      </Field>
      <Field label="Repositories" hint="(optional, owner/name, comma separated)">
        <input
          value={value.repos}
          onChange={(e) => onChange({ ...value, repos: e.target.value })}
          placeholder="Blank = every repository the token can read"
          className={INPUT}
        />
      </Field>
      <p className="text-[11.5px] leading-relaxed text-content/50">
        GitHub › Settings › Developer settings › Fine-grained tokens. Read-only access to issues, pull requests and
        contents is enough.
      </p>
    </div>
  );
}

function DiscordForm({ value, onChange }: { value: DiscordDraft; onChange: (value: DiscordDraft) => void }) {
  return (
    <div className="space-y-3">
      <Field label="Bot token">
        <SecretInput
          alwaysMask={true}
          revealLabel="Discord bot token"
          value={value.token}
          onChange={(e) => onChange({ ...value, token: e.target.value })}
          placeholder="Discord Developer Portal › Bot › Token"
          autoComplete="new-password"
          className={INPUT}
        />
      </Field>
      <div className="grid grid-cols-2 gap-2.5">
        <Field label="Server (Guild) ID">
          <input
            value={value.guildId}
            onChange={(e) => onChange({ ...value, guildId: e.target.value })}
            placeholder="e.g. 946447046339068004"
            className={INPUT}
          />
        </Field>
        <Field label="Server name" hint="(optional)">
          <input
            value={value.serverName}
            onChange={(e) => onChange({ ...value, serverName: e.target.value })}
            placeholder="e.g. Incord AI"
            className={INPUT}
          />
        </Field>
      </div>
      <Field label="Channels to watch" hint="(optional, names or IDs, comma separated)">
        <input
          value={value.watchChannels}
          onChange={(e) => onChange({ ...value, watchChannels: e.target.value })}
          placeholder="Blank = all public chat channels (ignores staff & read-only)"
          className={INPUT}
        />
      </Field>
      <div className="grid grid-cols-2 gap-2.5">
        <Field label="Releases channel ID" hint="(optional)">
          <input
            value={value.releasesChannelId}
            onChange={(e) => onChange({ ...value, releasesChannelId: e.target.value })}
            placeholder="Auto-post GitHub releases"
            className={INPUT}
          />
        </Field>
        <Field label="Welcome channel ID" hint="(optional)">
          <input
            value={value.welcomeChannelId}
            onChange={(e) => onChange({ ...value, welcomeChannelId: e.target.value })}
            placeholder="Greet new members"
            className={INPUT}
          />
        </Field>
      </div>
      <Field label="GitHub repos to announce" hint="(optional, owner/name, comma separated)">
        <input
          value={value.githubRepos}
          onChange={(e) => onChange({ ...value, githubRepos: e.target.value })}
          placeholder="e.g. incordai/Watchman, incordai/Incode, incordai/Insi"
          className={INPUT}
        />
      </Field>
      <Field label="Website Voice Guide index.json" hint="(optional — pre-recorded help audio)">
        <input
          value={value.voiceGuideUrl}
          onChange={(e) => onChange({ ...value, voiceGuideUrl: e.target.value })}
          placeholder="e.g. https://example.com/voice-guide/index.json"
          className={INPUT}
        />
      </Field>
      <div className="grid grid-cols-2 gap-2.5">
        <Field label="Version stat channel ID" hint="(optional)">
          <input
            value={value.versionStatChannelId}
            onChange={(e) => onChange({ ...value, versionStatChannelId: e.target.value })}
            placeholder="Auto-updates version stat"
            className={INPUT}
          />
        </Field>
        <Field label="Local TTS voice" hint="(Kokoro voice ID)">
          <input
            value={value.ttsVoice}
            onChange={(e) => onChange({ ...value, ttsVoice: e.target.value })}
            placeholder="af_heart"
            className={INPUT}
          />
        </Field>
      </div>
      <label className="flex cursor-pointer items-center gap-2 text-[12px] text-content/80">
        <input
          type="checkbox"
          checked={value.voiceReplies}
          onChange={(e) => onChange({ ...value, voiceReplies: e.target.checked })}
          className="rounded border-content/25"
        />
        <span>Create &amp; send native Discord voice notes using website help audio + Watchman local TTS</span>
      </label>
      <p className="text-[11.5px] leading-relaxed text-content/50">
        Discord Developer Portal › Bot › enable Message Content Intent (and Server Members Intent for welcomes). Kept in
        your OS credential store on this machine, never shown again.
      </p>
    </div>
  );
}

function browserLabel(id: string, browsers: readonly LoginBrowserOption[]): string {
  const found = browsers.find((b) => b.id === id);
  if (found) return found.label;
  switch (id) {
    case "chrome":
      return "Google Chrome";
    case "brave":
      return "Brave Browser";
    case "edge":
      return "Microsoft Edge";
    case "chromium":
      return "Chromium";
    default:
      return "Watchman Built-in WebView";
  }
}

function useSocialSessionLogin(
  site: SocialSite,
  label: string,
  profile: string,
  onSignedIn: () => void,
) {
  const [checking, setChecking] = useState(false);
  const [browsers, setBrowsers] = useState<LoginBrowserOption[]>([
    { id: "builtin", label: "Watchman Built-in WebView", available: true },
  ]);
  const [browser, setBrowserState] = useState<string>(() => preferredLoginBrowser());
  const [openedNotice, setOpenedNotice] = useState<string | null>(null);
  const errorKey = `connectors:login:${site}`;

  useEffect(() => {
    let active = true;
    void listLoginBrowsers().then((list) => {
      if (active) setBrowsers(list);
    });
    return () => {
      active = false;
    };
  }, []);

  const setBrowser = (next: string) => {
    setBrowserState(next);
    setPreferredLoginBrowser(next);
  };

  const open = async () => {
    try {
      const used = await openSocialLogin(site, profile, browser);
      clearError(errorKey);
      if (typeof used === "string" && used.trim()) {
        setOpenedNotice(`Opened in ${browserLabel(used, browsers)} — sign in there, then click "I've logged in".`);
      } else {
        setOpenedNotice(`Opened ${label} log-in window — sign in there, then click "I've logged in".`);
      }
    } catch (reason) {
      reportError(errorKey, `Couldn't open the ${label} log-in window`, {
        say: `The ${label} log-in window did not open. Try switching the Login browser or try again in a moment.`,
        details: reasonText(reason),
      });
    }
  };

  const check = async () => {
    setChecking(true);
    try {
      const signedIn = await socialLoginSignedIn(site, profile);
      if (signedIn) {
        clearError(errorKey);
        setOpenedNotice(null);
        onSignedIn();
        await closeSocialLogin(site, profile);
      } else {
        reportError(errorKey, `Not logged in to ${label} yet`, {
          say: `Finish logging in in the ${label} window, then check again.`,
        });
      }
    } catch (reason) {
      reportError(errorKey, `Couldn't check the ${label} log-in`, {
        say: `We could not tell whether you are logged in to ${label}. Try again in a moment.`,
        details: reasonText(reason),
      });
    } finally {
      setChecking(false);
    }
  };

  return { checking, browsers, browser, setBrowser, openedNotice, open, check };
}

function SessionForm({
  site,
  value,
  onChange,
}: {
  site: SocialSite;
  value: SessionDraft;
  onChange: (value: SessionDraft) => void;
}) {
  const label = connectorKind(site).label;
  const api = connectorKind(site).api;
  const limits = connectorLimits(site, value.way === "api" ? "api" : "login-window");
  const { checking, browsers, browser, setBrowser, openedNotice, open, check } = useSocialSessionLogin(
    site,
    label,
    value.profile,
    () => onChange({ ...value, signedIn: true }),
  );

  return (
    <div className="space-y-3">
      {api ? (
        <div role="radiogroup" aria-label={`How to connect ${label}`} className="flex gap-2">
          {(["account", "api"] as const).map((way) => (
            <button
              key={way}
              type="button"
              role="radio"
              aria-checked={value.way === way}
              onClick={() => onChange({ ...value, way })}
              className={value.way === way ? PRIMARY_BUTTON : SECONDARY_BUTTON}
            >
              {way === "account" ? "My account" : "Paid API"}
            </button>
          ))}
        </div>
      ) : null}
      {value.way === "api" && api ? (
        <>
          {api.fields.map((field) => (
            <Field key={field.name} label={field.label}>
              <SecretInput
                alwaysMask={true}
                revealLabel={field.label}
                value={value.apiFields[field.name] ?? ""}
                onChange={(e) => onChange({ ...value, apiFields: { ...value.apiFields, [field.name]: e.target.value } })}
                placeholder={field.placeholder}
                autoComplete="new-password"
                spellCheck={false}
                className={INPUT}
              />
            </Field>
          ))}
          <p className="text-[11.5px] leading-relaxed text-content/50">
            {api.help} Kept in your system's credential store on this machine, never shown again.
          </p>
        </>
      ) : (
        <SessionLogin
          label={label}
          signedIn={value.signedIn}
          checking={checking}
          browsers={browsers}
          browser={browser}
          openedNotice={openedNotice}
          onBrowserChange={setBrowser}
          onOpen={() => void open()}
          onCheck={() => void check()}
        />
      )}
      {value.way === "account" ? <p className="text-[11.5px] leading-relaxed text-amber-400/90">{ACCOUNT_RISK_NOTE}</p> : null}
      {limits ? <p className="text-[11.5px] leading-relaxed text-content/50">Limits: {limits.words}</p> : null}
      <Field label="Account" hint="(optional, to tell accounts apart)">
        <SecretInput
          alwaysMask={false}
          revealLabel="account handle"
          value={value.account}
          onChange={(e) => onChange({ ...value, account: e.target.value })}
          placeholder="Your handle or name"
          className={INPUT}
        />
      </Field>
    </div>
  );
}

function SessionLogin({
  label,
  signedIn,
  checking,
  browsers,
  browser,
  openedNotice,
  onBrowserChange,
  onOpen,
  onCheck,
}: {
  label: string;
  signedIn: boolean;
  checking: boolean;
  browsers: readonly LoginBrowserOption[];
  browser: string;
  openedNotice: string | null;
  onBrowserChange: (next: string) => void;
  onOpen: () => void;
  onCheck: () => void;
}) {
  const availableExternal = browsers.filter((b) => b.available && b.id !== "builtin");
  const autoTarget = availableExternal[0]?.label ?? "Watchman Built-in WebView";
  const validIds = new Set(["auto", "builtin", ...availableExternal.map((b) => b.id)]);
  const selectValue = validIds.has(browser) ? browser : "auto";

  return (
    <>
      <p className="text-[12px] leading-relaxed text-content/60">
        Opens an isolated profile for this {label} account (using Chrome/Brave if installed, or Watchman&apos;s built-in
        window). Session cookies are saved in your system credential store like API keys and kept across app updates.
      </p>
      {signedIn ? (
        <div className="flex items-center gap-2 text-[12.5px] text-emerald-400">
          <Check className="size-4" />
          Logged in to {label}
        </div>
      ) : (
        <div className="space-y-2.5">
          <label className="flex flex-wrap items-center gap-2 text-[12px] text-content/60">
            <span>Login browser</span>
            <select
              data-social-login-browser
              value={selectValue}
              onChange={(e) => onBrowserChange(e.target.value)}
              className="rounded-md border border-content/15 bg-content/5 px-2 py-1 text-[12px] text-content"
            >
              <option value="auto">Auto ({autoTarget})</option>
              {availableExternal.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.label}
                </option>
              ))}
              <option value="builtin">Watchman Built-in WebView</option>
            </select>
          </label>
          <div className="flex gap-2">
            <button type="button" className={SECONDARY_BUTTON} onClick={onOpen}>
              <LogIn className="size-3.5" />
              Open {label} log-in
            </button>
            <button type="button" className={SECONDARY_BUTTON} disabled={checking} onClick={onCheck}>
              {checking ? "Checking…" : "I've logged in"}
            </button>
          </div>
          {openedNotice ? <p className="text-[11.5px] leading-relaxed text-content/65">{openedNotice}</p> : null}
        </div>
      )}
    </>
  );
}
