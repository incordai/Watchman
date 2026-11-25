// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useSyncExternalStore } from "react";
import { RefreshCw } from "../../../shared/ui/icons";
import { Modal } from "../../../shared/ui/Modal";
import {
  acceptSandboxSetup,
  closeSandboxSetup,
  declineSandboxSetup,
  sandboxPromptState,
  subscribeSandboxPrompt,
} from "../model/sandboxSetup";

/*
 * The sandbox's first-use question (rules: `model/sandboxSetup.ts`): why Antigravity's workers need it, what Windows
 * will ask, and what happens if the user says no. Placed once in `app/App.tsx`; shown only while a question is open.
 */
export function SandboxSetupCard() {
  const state = useSyncExternalStore(subscribeSandboxPrompt, sandboxPromptState, sandboxPromptState);
  if (!state) return null;
  const working = state.phase === "working";
  const failed = state.phase === "failed";
  return (
    <Modal
      onClose={working ? () => {} : failed ? closeSandboxSetup : declineSandboxSetup}
      title="Let Antigravity's workers edit safely"
      description="A one-time setup that needs Windows' permission."
      size="sm"
    >
      <div data-sandbox-setup className="flex flex-col gap-3 px-5 pb-5 pt-1 text-[12px] leading-5 text-content/75">
        <p>
          Antigravity's command line never asks before it changes a file. So that its workers can edit in Supervised and
          Auto anyway, Watchman runs each one inside a sandbox: it can change its own worktree and nothing else on this
          computer, and two workers cannot touch each other's files.
        </p>
        <p>
          Setting the sandbox up once needs administrator rights. When you choose Set up, Windows will ask whether to
          allow it; choose Yes. It makes a few local accounts the workers run as.
        </p>
        <p className="text-content/55">
          If you choose Not now, Antigravity keeps planning, and Codex or Claude make the edits. You can set the sandbox
          up later in Settings › Agents › Sandbox.
        </p>
        {failed ? (
          <p role="alert" className="text-[11px] leading-4 text-red-500">
            The setup did not finish: {state.detail}
          </p>
        ) : null}
        <div className="mt-1 flex justify-end gap-2">
          {failed ? (
            <button type="button" className="btn btn-ghost" onClick={closeSandboxSetup}>
              Close
            </button>
          ) : (
            <button type="button" className="btn btn-ghost" disabled={working} onClick={declineSandboxSetup}>
              Not now
            </button>
          )}
          <button type="button" className="btn btn-primary" disabled={working} onClick={() => void acceptSandboxSetup()} autoFocus>
            {working ? <RefreshCw className="size-3.5 animate-spin" aria-hidden /> : null}
            {working ? "Setting up…" : failed ? "Try again" : "Set up"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
