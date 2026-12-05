// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { Eye, EyeOff, ListBullet, RefreshCw, Terminal } from "../../shared/ui/icons";
import { saveMaskEmails, useMaskEmails } from "../../features/settings/model/displayPrefs";
import { FeedbackButton } from "../../features/feedback/ui/FeedbackButton";
import { SocialLinks } from "../../shared/ui/SocialLinks";
import { useEffect, useRef, useState } from "react";
import { HarnessIcon } from "../../features/sessions/ui/HarnessIcon";
import { Popover, type PopoverDismissReason } from "../../shared/ui/Popover";
import {
  rateLimitsForModel,
  type ProviderRateLimits,
  type RateLimitProvider,
} from "../../features/providers/model/rateLimits";
import { useCachedRateLimits } from "../../features/providers/model/rateLimitsCache";
import {
  HARNESS_LABEL,
  HARNESS_TITLE,
  type HarnessId,
} from "../../features/sessions/model/session";
import {
  loginHarness,
  supportsHarnessLogin,
} from "../../integrations/harness/core/auth";
import {
  runningTerminalChipLabel,
  type RunningTerminal,
} from "../../features/terminal/model/terminalTab";
import { MOD } from "../../platform/tauri/platform";
import { UsageProviderChip } from "./UsageProviderChip";
import { SystemResourceMeter } from "./SystemResourceMeter";
import { setDecisionFooterSlot } from "../../features/notifications/model/decisionFooterSlot";
import { PiUsage } from "./PiUsage";
import {
  refreshApiCredits,
  refreshIncordCredits,
  useApiCredits,
  useIncordCredits,
} from "../../features/providers/model/incordCredits";
import { IncodeUsageChip, type IncodeCliUsage } from "./IncodeUsageChip";
import {
  ProviderSignInPanel,
  type ProviderSignInState,
} from "../../features/sessions/ui/ProviderSignInPanel";
import type { ProviderAccountProvider } from "../../features/providers/model/providerAccounts";
import {
  useAccountActions,
  useAccountsVersion,
  useCodexReset,
  useProviderUsage,
  useReconnect,
  useUsageJobs,
  useUsageTargets,
} from "./useUsageLimits";

const CLOCK_MS = 30_000;

export type UsageFooterSession = {
  id?: string;
  harness: HarnessId;
  model?: string;
  authRequired?: boolean;
  providerAccountId?: string;
};

type TerminalControls = {
  terminals?: RunningTerminal[];
  terminalOpen?: boolean;
  onToggleTerminal?: (fileId: string) => void;
  onNewTerminal?: () => void;
  /** Opens the project's terminal dock, or collapses it when it is open. */
  onToggleProjectTerminal?: () => void;
  /** The project already has terminals: the button toggles their dock. */
  projectTerminalActive?: boolean;
  /** The dock is open: the button shows pressed. */
  projectTerminalOpen?: boolean;
};

/** An Incode session spends the usage of the CLI it runs on; say so. */
function presentationFor(provider: RateLimitProvider, viaIncode: boolean, detail?: string) {
  if (!viaIncode && !detail) return undefined;
  return {
    harness: provider,
    label: HARNESS_TITLE[provider],
    sourceLabel: [viaIncode ? "Used by this Incode session" : null, detail].filter(Boolean).join(" · "),
  };
}

/** The Antigravity model group whose limits are shown, by its label. */
function antigravityGroupLabel(limits: ProviderRateLimits): string | undefined {
  return limits.groups?.find((group) => group.session === limits.session && group.weekly === limits.weekly)
    ?.label;
}

function footerAriaLabel(usage: boolean, terminals: boolean, session: boolean): string | undefined {
  if (usage) return "Provider usage";
  if (terminals) return "Terminals";
  return session ? "Session" : undefined;
}

/** Ticks every half minute, so reset times stay current. */
function useClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

function useFooterUsageData(
  providers: RateLimitProvider[],
  session: UsageFooterSession | undefined,
  project: string | undefined,
) {
  const now = useClock();
  useAccountsVersion();
  const claude = useProviderUsage("claude", session, project);
  const codex = useProviderUsage("codex", session, project);
  const opencode = useCachedRateLimits("opencode");
  const antigravityUsage = useProviderUsage("antigravity", session, project);
  const antigravity = {
    ...antigravityUsage,
    limits: rateLimitsForModel(
      antigravityUsage.limits,
      session?.harness === "antigravity" ? session.model : undefined,
    ),
  };
  const targets = useUsageTargets(providers, claude, codex, antigravity);
  const { refreshing, refresh, exclusive } = useUsageJobs(targets);

  const viaIncode = session?.harness === "incode";
  const credits = useIncordCredits(viaIncode);
  const apiCredits = useApiCredits();
  const wantAntigravity = providers.includes("antigravity");
  const showOpencodeChip = providers.includes("opencode") && opencode.status !== "unavailable";
  const showUsage =
    providers.includes("claude") || providers.includes("codex") || showOpencodeChip || wantAntigravity || viaIncode;
  const incodeClis: IncodeCliUsage[] = [
    ...(providers.includes("claude") ? [{ provider: "claude" as const, limits: claude.limits }] : []),
    ...(providers.includes("codex") ? [{ provider: "codex" as const, limits: codex.limits }] : []),
    ...(wantAntigravity ? [{ provider: "antigravity" as const, limits: antigravity.limits }] : []),
  ];

  return {
    now, claude, codex, opencode, antigravity, refreshing, refresh, exclusive,
    viaIncode, credits, apiCredits, wantAntigravity, showOpencodeChip, showUsage, incodeClis,
  };
}

export function UsageFooter({
  providers,
  session,
  project,
  onSelectAccount,
  onManageAccounts,
  onToggleTasks,
  tasksOpen = false,
  ...terminalControls
}: {
  providers: RateLimitProvider[];
  session?: UsageFooterSession;
  project?: string;
  onSelectAccount?: (
    provider: ProviderAccountProvider,
    accountId: string,
  ) => void;
  onManageAccounts?: (provider: ProviderAccountProvider) => void;
  onToggleTasks?: () => void;
  tasksOpen?: boolean;
} & TerminalControls) {
  const data = useFooterUsageData(providers, session, project);
  const isPi = session?.harness === "pi";
  const hasTerminalControls =
    (terminalControls.terminals?.length ?? 0) > 0 ||
    Boolean(terminalControls.onNewTerminal || terminalControls.onToggleProjectTerminal);

  const usage = data.viaIncode ? (
    <>
      <IncodeUsageChip clis={data.incodeClis} credits={data.credits} apiCredits={data.apiCredits} activeModel={session?.model} now={data.now} />
      <RefreshUsageButton
        refreshing={data.refreshing}
        onRefresh={() => {
          void refreshIncordCredits();
          void refreshApiCredits();
          void data.refresh();
        }}
      />
    </>
  ) : (
    <>
      <AccountUsageChips
        claude={{ ...data.claude, shown: providers.includes("claude") }}
        codex={{ ...data.codex, shown: providers.includes("codex") }}
        antigravity={{ ...data.antigravity, shown: data.wantAntigravity }}
        now={data.now}
        project={project}
        viaIncode={data.viaIncode}
        exclusive={data.exclusive}
        onSelectAccount={onSelectAccount}
        onManageAccounts={onManageAccounts}
      />
      <OtherUsageChips
        opencode={data.showOpencodeChip ? data.opencode : null}
        now={data.now}
        project={project}
      />
      <RefreshUsageButton refreshing={data.refreshing} onRefresh={() => void data.refresh()} />
    </>
  );

  return (
    <footer
      aria-label={footerAriaLabel(data.showUsage || isPi, hasTerminalControls, Boolean(session))}
      data-usage-footer
      className="body-glass flex h-7 shrink-0 items-center gap-1.5 overflow-x-auto border-t border-stroke px-3 text-[11px] text-content/55"
    >
      {isPi && session ? (
        <PiUsage key={`${session.id}:${session.model}`} model={session.model} now={data.now} />
      ) : data.showUsage ? (
        usage
      ) : session ? (
        <SessionChip key={session.id ?? session.harness} session={session} />
      ) : null}
      <FeedbackButton />
      <SocialLinks compact />
      <div className="ml-auto flex shrink-0 items-center gap-2">
        <span ref={setDecisionFooterSlot} className="flex items-center empty:hidden" />
        <PrivacyMaskFooterButton />
        <SystemResourceMeter />
        {onToggleTasks ? (
          <button
            type="button"
            className={`inline-flex h-5 shrink-0 items-center gap-1.5 whitespace-nowrap rounded px-1.5 hover:bg-content/10 ${
              tasksOpen ? "text-accent" : "text-content/40 hover:text-content"
            }`}
            aria-label="Task blackboard"
            aria-pressed={tasksOpen}
            title="Task blackboard"
            onClick={onToggleTasks}
          >
            <ListBullet className="size-3.5" strokeWidth={1.75} aria-hidden />
            <span>Tasks</span>
          </button>
        ) : null}
        <FooterTerminalControls {...terminalControls} />
      </div>
    </footer>
  );
}

type ProviderUsage = ReturnType<typeof useProviderUsage>;

/**
 * Claude's, Codex's, and Antigravity's chips, each read for its account, with
 * that account's actions: pick or add one, sign in again, and (Codex) spend a
 * reset credit. The jobs run through the footer's one queue (`exclusive`,
 * `useUsageJobs`).
 */
function AccountUsageChips({
  claude,
  codex,
  antigravity,
  now,
  project,
  viaIncode,
  exclusive,
  onSelectAccount,
  onManageAccounts,
}: {
  claude: ProviderUsage & { shown: boolean };
  codex: ProviderUsage & { shown: boolean };
  antigravity: ProviderUsage & { shown: boolean };
  now: number;
  project?: string;
  viaIncode: boolean;
  exclusive: ReturnType<typeof useUsageJobs>["exclusive"];
  onSelectAccount?: (provider: ProviderAccountProvider, accountId: string) => void;
  onManageAccounts?: (provider: ProviderAccountProvider) => void;
}) {
  const consumeCodexReset = useCodexReset(exclusive, codex.accountId);
  const reconnectClaude = useReconnect(exclusive, "claude", claude.accountId);
  const reconnectCodex = useReconnect(exclusive, "codex", codex.accountId);
  const { selectAccount, addAccount } = useAccountActions(project, onSelectAccount);
  const manage = (provider: ProviderAccountProvider) =>
    onManageAccounts ? () => onManageAccounts(provider) : undefined;
  return (
    <>
      {claude.shown ? (
        <UsageProviderChip
          limits={claude.limits}
          now={now}
          presentation={presentationFor("claude", viaIncode)}
          accounts={claude.accounts}
          accountId={claude.accountId}
          onSelectAccount={(accountId) => selectAccount("claude", accountId)}
          onAddAccount={(label) => addAccount("claude", label)}
          onManageAccounts={manage("claude")}
          onReconnect={reconnectClaude}
        />
      ) : null}
      {codex.shown ? (
        <UsageProviderChip
          limits={codex.limits}
          now={now}
          presentation={presentationFor("codex", viaIncode)}
          project={project}
          accounts={codex.accounts}
          accountId={codex.accountId}
          onSelectAccount={(accountId) => selectAccount("codex", accountId)}
          onAddAccount={(label) => addAccount("codex", label)}
          onManageAccounts={manage("codex")}
          onConsumeReset={consumeCodexReset}
          onReconnect={reconnectCodex}
        />
      ) : null}
      {antigravity.shown ? (
        <UsageProviderChip
          limits={antigravity.limits}
          now={now}
          project={project}
          presentation={presentationFor(
            "antigravity",
            viaIncode,
            antigravityGroupLabel(antigravity.limits),
          )}
          accounts={antigravity.accounts}
          accountId={antigravity.accountId}
          onSelectAccount={(accountId) => selectAccount("antigravity", accountId)}
          onAddAccount={(label) => addAccount("antigravity", label)}
          onManageAccounts={manage("antigravity")}
        />
      ) : null}
    </>
  );
}

/** Providers read with no account of their own (OpenCode). */
function OtherUsageChips({
  opencode,
  now,
  project,
}: {
  opencode: ProviderRateLimits | null;
  now: number;
  project?: string;
}) {
  return (
    <>
      {opencode ? <UsageProviderChip limits={opencode} now={now} project={project} /> : null}
    </>
  );
}

function PrivacyMaskFooterButton() {
  const masked = useMaskEmails();
  const label = masked
    ? "Privacy mask is on — click to show personal details"
    : "Privacy mask is off — click to hide personal details";
  return (
    <button
      type="button"
      data-privacy-mask-toggle
      aria-label={label}
      aria-pressed={masked}
      title={label}
      onClick={() => saveMaskEmails(!masked)}
      className={`inline-flex h-5 shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 transition-colors hover:bg-content/10 ${
        masked ? "text-content/55 hover:text-content" : "text-amber-500 dark:text-amber-300"
      }`}
    >
      {masked ? (
        <EyeOff className="size-3.5" strokeWidth={1.75} aria-hidden />
      ) : (
        <Eye className="size-3.5" strokeWidth={1.75} aria-hidden />
      )}
      <span>{masked ? "Hide" : "Show"}</span>
    </button>
  );
}

function RefreshUsageButton({ refreshing, onRefresh }: { refreshing: boolean; onRefresh: () => void }) {
  return (
    <button
      type="button"
      className="grid size-4.5 shrink-0 place-items-center rounded text-content/40 hover:bg-content/10 hover:text-content disabled:opacity-50"
      aria-label="Refresh usage"
      title="Refresh usage"
      disabled={refreshing}
      onClick={onRefresh}
    >
      <RefreshCw className={`size-2.5 ${refreshing ? "animate-spin" : ""}`} strokeWidth={1.75} aria-hidden />
    </button>
  );
}

/** The footer's right side: the running terminals, or a button that opens one. */
function FooterTerminalControls({
  terminals = [],
  terminalOpen = false,
  onToggleTerminal,
  onNewTerminal,
  onToggleProjectTerminal,
  projectTerminalActive = false,
  projectTerminalOpen = false,
}: TerminalControls) {
  if (terminals.length > 0) {
    return <RunningTerminalChip terminals={terminals} open={terminalOpen} onToggle={onToggleTerminal} />;
  }
  if (!onNewTerminal && !onToggleProjectTerminal) return null;
  const label = projectTerminalActive ? "Terminal" : `New Terminal (${MOD}\`)`;
  const onClick = projectTerminalActive
    ? (onToggleProjectTerminal ?? onNewTerminal)
    : (onNewTerminal ?? onToggleProjectTerminal);
  return (
    <button
      type="button"
      className={`inline-flex h-5 shrink-0 items-center gap-1.5 whitespace-nowrap rounded px-1.5 hover:bg-content/10 ${
        projectTerminalOpen ? "text-accent" : "text-content/40 hover:text-content"
      }`}
      aria-label={label}
      aria-pressed={projectTerminalOpen}
      title={label}
      onClick={onClick}
    >
      <Terminal className="size-3.5" strokeWidth={1.75} aria-hidden />
      <span>Terminal</span>
    </button>
  );
}

function TerminalLiveMark() {
  return (
    <span className="terminal-live shrink-0" aria-hidden>
      <span className="terminal-live-bar" />
      <span className="terminal-live-bar" />
      <span className="terminal-live-bar" />
    </span>
  );
}

function SessionChip({ session }: { session: UsageFooterSession }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [loginState, setLoginState] = useState<ProviderSignInState>("idle");
  const [loginError, setLoginError] = useState<string | null>(null);
  const authRequired = Boolean(
    session.authRequired && loginState !== "complete",
  );
  const canLogin = authRequired && supportsHarnessLogin(session.harness);

  useEffect(() => {
    if (!session.authRequired && loginState === "complete") {
      setLoginState("idle");
    }
  }, [loginState, session.authRequired]);

  const dismiss = (reason: PopoverDismissReason) => {
    setOpen(false);
    if (reason === "escape") {
      requestAnimationFrame(() => trigger.current?.focus());
    }
  };

  const signIn = async () => {
    setLoginState("running");
    setLoginError(null);
    try {
      await loginHarness(session.harness);
      setOpen(false);
      setLoginState("complete");
    } catch (error) {
      setLoginError(
        error instanceof Error ? error.message : "Could not complete sign-in",
      );
      setLoginState("error");
    }
  };

  if (!canLogin) {
    return (
      <span
        className="inline-flex min-w-0 items-center gap-1.5 whitespace-nowrap"
        title={HARNESS_TITLE[session.harness]}
      >
        <HarnessIcon harness={session.harness} className="size-3 shrink-0" />
        <span>{HARNESS_LABEL[session.harness]}</span>
      </span>
    );
  }

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="-mx-1 inline-flex h-5 min-w-0 shrink-0 items-center gap-1.5 whitespace-nowrap rounded px-1 text-content/55 transition-[background-color,color,transform] duration-150 ease-out hover:bg-content/10 hover:text-content focus-visible:outline-2 focus-visible:outline-accent active:scale-[0.97]"
        aria-label={`${HARNESS_TITLE[session.harness]} sign-in required`}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={`${HARNESS_TITLE[session.harness]} sign-in required`}
        onClick={() => setOpen((value) => !value)}
      >
        <HarnessIcon harness={session.harness} className="size-3 shrink-0" />
        <span>{HARNESS_LABEL[session.harness]}</span>
        {authRequired ? (
          <span className="text-[10px] text-amber-600 dark:text-amber-300">
            sign in
          </span>
        ) : null}
      </button>
      {open ? (
        <Popover
          anchor={trigger}
          side="top"
          align="start"
          gap={7}
          width={300}
          autoFocus
          onDismiss={dismiss}
          role="dialog"
          aria-label={`${HARNESS_TITLE[session.harness]} sign-in`}
          tabIndex={-1}
          className="text-content"
        >
          <ProviderSignInPanel
            harness={session.harness}
            state={loginState}
            error={loginError}
            onSignIn={() => void signIn()}
          />
        </Popover>
      ) : null}
    </>
  );
}

function RunningTerminalChip({
  terminals,
  open: panelOpen,
  onToggle,
}: {
  terminals: RunningTerminal[];
  open: boolean;
  onToggle?: (fileId: string) => void;
}) {
  const root = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const label = runningTerminalChipLabel(terminals);
  const many = terminals.length > 1;
  const title = terminals
    .map((terminal) => `"${terminal.process}" in ${terminal.label}`)
    .join("\n");
  const ariaLabel =
    terminals.length === 1
      ? panelOpen
        ? `Hide ${terminals[0]?.process}`
        : `Show ${terminals[0]?.process}`
      : panelOpen
        ? "Hide running terminals"
        : `${terminals.length} terminals are running processes`;

  const toggle = (fileId: string) => {
    setMenuOpen(false);
    onToggle?.(fileId);
  };

  return (
    <>
      <button
        ref={root}
        type="button"
        className="inline-flex min-w-0 max-w-[16rem] items-center gap-1.5 whitespace-nowrap rounded px-1 -mx-1 hover:bg-content/10 hover:text-content"
        aria-label={ariaLabel}
        aria-pressed={panelOpen}
        aria-expanded={many && !panelOpen ? menuOpen : undefined}
        aria-haspopup={many && !panelOpen ? "menu" : undefined}
        title={title}
        onClick={() => {
          if (panelOpen || !many) {
            const target = terminals[0];
            if (target) toggle(target.id);
            return;
          }
          setMenuOpen((value) => !value);
        }}
      >
        <TerminalLiveMark />
        <span className="truncate font-mono text-[10px] tabular-nums">
          {label}
        </span>
      </button>
      {menuOpen && many && !panelOpen ? (
        <Popover
          anchor={root}
          side="top"
          align="end"
          autoFocus
          onDismiss={() => setMenuOpen(false)}
          role="menu"
          aria-label="Running terminals"
          className="min-w-[12rem] p-1"
        >
          {terminals.map((terminal) => (
            <button
              key={terminal.id}
              type="button"
              role="menuitem"
              className="flex h-7 w-full items-center gap-2 rounded-lg px-2 text-left text-[12px] leading-none text-content hover:bg-content/10"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => toggle(terminal.id)}
            >
              <span className="min-w-0 flex-1 truncate">
                {terminal.process}
              </span>
              <span className="max-w-[7rem] shrink-0 truncate text-[11px] text-content/40">
                {terminal.label}
              </span>
            </button>
          ))}
        </Popover>
      ) : null}
    </>
  );
}
