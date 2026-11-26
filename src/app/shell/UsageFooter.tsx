// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { RefreshCw, Terminal } from "../../shared/ui/icons";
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
import { setDecisionFooterSlot } from "../../features/notifications/model/decisionFooterSlot";
import { PiUsage } from "./PiUsage";
import {
  creditsText,
  refreshApiCredits,
  refreshIncordCredits,
  useApiCredits,
  useIncordCredits,
  type ApiCredit,
  type IncordCredits,
} from "../../features/providers/model/incordCredits";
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

/** An Incord Code session spends the usage of the CLI it runs on; say so. */
function presentationFor(provider: RateLimitProvider, viaIncode: boolean, detail?: string) {
  if (!viaIncode && !detail) return undefined;
  return {
    harness: provider,
    label: HARNESS_TITLE[provider],
    sourceLabel: [viaIncode ? "Used by this Incord Code session" : null, detail].filter(Boolean).join(" · "),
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

export function UsageFooter({
  providers,
  session,
  project,
  onSelectAccount,
  onManageAccounts,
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
} & TerminalControls) {
  const now = useClock();
  useAccountsVersion();
  const claude = useProviderUsage("claude", session, project);
  const codex = useProviderUsage("codex", session, project);
  const opencode = useCachedRateLimits("opencode");
  // One account: agy keeps one sign-in per computer. Shown for the group the
  // session's model draws from (`rateLimitsForModel`).
  const antigravity = rateLimitsForModel(
    useCachedRateLimits("antigravity"),
    session?.harness === "antigravity" ? session.model : undefined,
  );
  const targets = useUsageTargets(providers, claude, codex);
  const { refreshing, refresh, exclusive } = useUsageJobs(targets);

  const viaIncode = session?.harness === "incode";
  const credits = useIncordCredits(viaIncode);
  const apiCredits = useApiCredits();
  const wantAntigravity = providers.includes("antigravity");
  const showOpencodeChip = providers.includes("opencode") && opencode.status !== "unavailable";
  const showUsage =
    providers.includes("claude") || providers.includes("codex") || showOpencodeChip || wantAntigravity || viaIncode;
  const isPi = session?.harness === "pi";
  const hasTerminalControls =
    (terminalControls.terminals?.length ?? 0) > 0 ||
    Boolean(terminalControls.onNewTerminal || terminalControls.onToggleProjectTerminal);

  const usage = (
    <>
      <AccountUsageChips
        claude={{ ...claude, shown: providers.includes("claude") }}
        codex={{ ...codex, shown: providers.includes("codex") }}
        now={now}
        project={project}
        viaIncode={viaIncode}
        exclusive={exclusive}
        onSelectAccount={onSelectAccount}
        onManageAccounts={onManageAccounts}
      />
      <OtherUsageChips
        opencode={showOpencodeChip ? opencode : null}
        antigravity={wantAntigravity ? antigravity : null}
        now={now}
        project={project}
        viaIncode={viaIncode}
      />
      {viaIncode ? <IncordCreditsChip credits={credits} /> : null}
      {viaIncode ? <ApiCreditsChips credits={apiCredits} /> : null}
      <RefreshUsageButton
        refreshing={refreshing}
        onRefresh={() => {
          if (viaIncode) {
            void refreshIncordCredits();
            void refreshApiCredits();
          }
          void refresh();
        }}
      />
    </>
  );

  return (
    <footer
      aria-label={footerAriaLabel(showUsage || isPi, hasTerminalControls, Boolean(session))}
      // The app's own surface (`.body-glass`, styles/index.css), as the panels above it. The dot
      // backdrop stops at its top edge and ignores the pointer over it (`data-usage-footer`,
      // read by app/shell/DotGridBackdrop.tsx).
      data-usage-footer
      className="body-glass flex h-7 shrink-0 items-center gap-1.5 overflow-x-auto border-t border-stroke px-3 text-[11px] text-content/55"
    >
      {isPi && session ? (
        <PiUsage key={`${session.id}:${session.model}`} model={session.model} now={now} />
      ) : showUsage ? (
        usage
      ) : session ? (
        <SessionChip key={session.id ?? session.harness} session={session} />
      ) : null}
      {/* Report an issue to the Incord team (`features/feedback`). */}
      <FeedbackButton />
      {/* Incord's accounts (`shared/lib/socialLinks.ts`), as in Settings › About. */}
      <SocialLinks compact />
      <div className="ml-auto flex shrink-0 items-center gap-2">
        {/* Minimized decision cards wait here (`decisionFooterSlot.ts`). */}
        <span ref={setDecisionFooterSlot} className="flex items-center empty:hidden" />
        <FooterTerminalControls {...terminalControls} />
      </div>
    </footer>
  );
}

type ProviderUsage = ReturnType<typeof useProviderUsage>;

/**
 * Claude's and Codex's chips, each read for its account, with that account's
 * actions: pick or add one, sign in again, and (Codex) spend a reset credit.
 * The jobs run through the footer's one queue (`exclusive`, `useUsageJobs`).
 */
function AccountUsageChips({
  claude,
  codex,
  now,
  project,
  viaIncode,
  exclusive,
  onSelectAccount,
  onManageAccounts,
}: {
  claude: ProviderUsage & { shown: boolean };
  codex: ProviderUsage & { shown: boolean };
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
    </>
  );
}

/** The providers read with no account of their own: OpenCode, and Antigravity's one sign-in. */
function OtherUsageChips({
  opencode,
  antigravity,
  now,
  project,
  viaIncode,
}: {
  opencode: ProviderRateLimits | null;
  antigravity: ProviderRateLimits | null;
  now: number;
  project?: string;
  viaIncode: boolean;
}) {
  return (
    <>
      {opencode ? <UsageProviderChip limits={opencode} now={now} project={project} /> : null}
      {antigravity ? (
        <UsageProviderChip
          limits={antigravity}
          now={now}
          project={project}
          presentation={presentationFor("antigravity", viaIncode, antigravityGroupLabel(antigravity))}
        />
      ) : null}
    </>
  );
}

/**
 * The Incord API credit balance, beside the CLI limits in an Incode session's footer (the owner, 2026-11-27), read
 * by itself every 10 minutes (`incordCredits.ts`). Nothing while no balance has been read; "no key" when the account
 * has no Incord key.
 */
export function IncordCreditsChip({ credits }: { credits: IncordCredits }) {
  if (credits.status === "unknown") return null;
  const text = credits.status === "ok" ? creditsText(credits.usd) : "no key";
  const title =
    credits.status === "ok"
      ? `Incord API credits: ${creditsText(credits.usd)} left`
      : "No Incord API key: link your Incord account in Settings to use Incord's models";
  return (
    <span
      className="flex shrink-0 items-center gap-1 rounded px-1 text-content/55"
      title={title}
      aria-label={title}
      data-incord-credits
    >
      <span className="text-content/40">Incord</span>
      <span className={credits.status === "ok" && credits.usd <= 0 ? "text-red-400" : "text-content/70"}>{text}</span>
    </span>
  );
}

/**
 * What each API service's key has left, beside the Incord balance (the owner, 2026-11-27): "OpenRouter API $3.20" or
 * "no limit". Only the services that document a balance a key can read are listed (engine `credits.rs`).
 */
export function ApiCreditsChips({ credits }: { credits: ApiCredit[] }) {
  return (
    <>
      {credits.map((credit) => {
        const name = credit.title.replace(/\s+API$/i, "");
        const spending = credit.spent !== undefined;
        const text = credit.error
          ? "?"
          : spending
            ? credit.spent === null || credit.spent === undefined
              ? "?"
              : `${creditsText(credit.spent)} this month`
            : !credit.limited
              ? "no limit"
              : credit.left === null
                ? "?"
                : creditsText(credit.left);
        const title = credit.error
          ? `${credit.title}: ${spending ? "the spending" : "the balance"} could not be read (${credit.error})`
          : spending
            ? `${credit.title}: ${text} spent (the service reports spending, not a balance; up to a day behind)`
            : !credit.limited
              ? `${credit.title}: this key has no spending limit`
              : `${credit.title}: ${text} left on this key`;
        return (
          <span key={credit.title} className="flex shrink-0 items-center gap-1 rounded px-1" title={title} aria-label={title} data-api-credit>
            <span className="text-content/40">{name}</span>
            <span className={credit.limited && credit.left !== null && credit.left <= 0 ? "text-red-400" : "text-content/70"}>{text}</span>
          </span>
        );
      })}
    </>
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
