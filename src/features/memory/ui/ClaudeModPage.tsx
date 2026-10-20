import { useEffect, useState } from "react";
import { LoaderCircle } from "../../../shared/ui/icons";
import { useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import { clearError, reasonText, reportError } from "../../notifications/model/errorNotices";
import { ConfirmDialog } from "../../team/ui/parts";
import { MEMORY_ENGINE_ORIGIN } from "../model/memoryEngine";
import {
  fetchClaudeMod,
  setClaudeDelivery,
  type ClaudeDelivery,
  type ClaudeModStatus,
  type InstallStep,
} from "../model/claudeMod";
import { HeaderPanel } from "./menuSlot";

const ERROR = { read: "memory:claude-mod-read", change: "memory:claude-mod-change" } as const;

const OPTIONS: { value: ClaudeDelivery; title: string; desc: string; confirm: string }[] = [
  {
    value: "hooks",
    title: "Settings hooks",
    desc: "Claude Code runs Incord from its settings.json. Works everywhere.",
    confirm: "Claude Code will run Incord from its settings.json hooks, and the Incord mod stands down.",
  },
  {
    value: "mod",
    title: "Incord mod",
    desc: "The mod runs Incord, and long memory context reaches the model whole. A Claude Code your organisation manages does not run it.",
    confirm:
      "The Incord mod will run Incord in Claude Code, and the settings.json hooks are taken out. A Claude Code your organisation manages does not run the mod.",
  },
];

/**
 * Claude Code: how Claude Code reaches Incord's memory, rules and guard —
 * its settings hooks or the Incord mod (model/claudeMod.ts). Only one runs.
 * A switch is confirmed first, the engine applies it at once, and the page
 * then shows what the engine reports, with one line per thing it changed, so
 * a step that failed is seen rather than assumed to have worked.
 */
export function ClaudeModPage() {
  const [status, setStatus] = useState<ClaudeModStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const [steps, setSteps] = useState<InstallStep[]>([]);
  const [asking, setAsking] = useState<ClaudeDelivery | null>(null);
  const [busy, setBusy] = useState(false);
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();

  useEffect(() => {
    fetchClaudeMod()
      .then((next) => {
        setStatus(next);
        setFailed(false);
        clearError(ERROR.read);
      })
      .catch((reason: unknown) => {
        setFailed(true);
        reportError(
          ERROR.read,
          "Couldn't read the Claude Code connection",
          `Watchman reads it from Incord at ${MEMORY_ENGINE_ORIGIN} — is Incord running? (${reasonText(reason)})`,
        );
      });
  }, []);

  const choose = async (delivery: ClaudeDelivery) => {
    setBusy(true);
    try {
      const answer = await setClaudeDelivery(delivery);
      setStatus(answer.status);
      setSteps(answer.steps);
      clearError(ERROR.change);
    } catch (reason) {
      reportError(ERROR.change, "Couldn't switch the Claude Code connection", reasonText(reason));
    } finally {
      setBusy(false);
    }
  };

  const asked = OPTIONS.find((o) => o.value === asking);
  return (
    <div ref={lockOverscroll} className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-none">
      <HeaderPanel>
        <span className="shrink-0">
          {status ? `In use: ${OPTIONS.find((o) => o.value === status.delivery)?.title}` : failed ? "Not available" : "Checking…"}
        </span>
      </HeaderPanel>

      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-6 py-5 pb-10">
        <p className="text-[12.5px] leading-relaxed text-content/55">
          How Claude Code runs Incord's memory, rules and guard. One of the two runs, never both.
        </p>

        {status === null ? (
          failed ? (
            <p className="py-6 text-center text-[12px] text-content/45">Not available</p>
          ) : (
            <p className="flex items-center justify-center gap-2 py-6 text-[12px] text-content/45">
              <LoaderCircle className="size-3.5 animate-spin" />
              Checking the Claude Code connection…
            </p>
          )
        ) : (
          <>
            <div role="radiogroup" aria-label="Claude Code connection" className="grid gap-2 min-[640px]:grid-cols-2">
              {OPTIONS.map((o) => {
                const on = status.delivery === o.value;
                return (
                  <button
                    key={o.value}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    disabled={busy || on}
                    onClick={() => setAsking(o.value)}
                    className={`rounded-xl border px-3.5 py-3 text-left transition-colors ${
                      on ? "border-accent bg-content/5" : "border-stroke hover:bg-content/5"
                    } disabled:cursor-default`}
                  >
                    <span className="block text-[13px] font-semibold text-content">
                      {o.title}
                      {on ? <span className="font-normal text-content/50"> — in use</span> : null}
                    </span>
                    <span className="mt-0.5 block text-[12px] leading-relaxed text-content/55">{o.desc}</span>
                  </button>
                );
              })}
            </div>

            {busy ? (
              <p className="flex items-center gap-2 text-[12px] text-content/55">
                <LoaderCircle className="size-3.5 animate-spin" />
                Switching…
              </p>
            ) : null}

            <section aria-label="Mod files" className="flex flex-col gap-0.5 text-[12px] leading-relaxed text-content/60">
              <p>
                Mod files:{" "}
                {status.files.current
                  ? `up to date${status.files.version ? ` (v${status.files.version})` : ""}`
                  : "not yet written by this version — they come with the next setup"}
              </p>
              {status.profiles.map((p) => (
                <p key={p.dir}>
                  {p.profile}:{" "}
                  {!p.installed
                    ? "mod not installed"
                    : p.current
                      ? `mod installed${p.version ? ` (v${p.version})` : ""}`
                      : `mod installed, older version (${p.version ? `v${p.version}` : "unknown"}) — updated on the next setup`}
                </p>
              ))}
            </section>

            {steps.length > 0 ? (
              <section aria-label="What the switch did">
                <h3 className="text-[11px] font-semibold tracking-wider text-content/45 uppercase">What the switch did</h3>
                <ul className="mt-1 flex flex-col gap-0.5 text-[12px]">
                  {steps.map((s) => (
                    <li key={s.id} className={s.status === "failed" ? "text-red-400" : "text-content/60"}>
                      {s.label}
                      {s.status === "skipped" ? " (skipped)" : s.status === "failed" ? " (failed)" : ""}
                      {s.detail ? `: ${s.detail}` : ""}
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </>
        )}
      </div>

      {asked ? (
        <ConfirmDialog
          title={`Switch to ${asked.title}?`}
          body={asked.confirm}
          confirmLabel={`Use ${asked.title}`}
          onCancel={() => setAsking(null)}
          onConfirm={() => {
            setAsking(null);
            void choose(asked.value);
          }}
        />
      ) : null}
    </div>
  );
}
