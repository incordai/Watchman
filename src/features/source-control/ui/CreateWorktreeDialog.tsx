// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useProjectBranchesState } from "../hooks/useProjectBranches";
import { LAYER } from "../../../shared/lib/layers";
import { createWorktree, type Worktree } from "../model/worktrees";
import {
  approveWorktreeSetup,
  runWorktreeSetup,
  setupFailure,
  worktreeSetupConfig,
  type WorktreeSetupConfig,
} from "../model/worktreeSetup";
import { reasonText, reportError } from "../../notifications/model/errorNotices";
import { prettyCwd } from "../../../shared/lib/paths";
import { Modal } from "../../../shared/ui/Modal";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { Loader } from "../../../shared/ui/icons";

export function CreateWorktreeDialog({
  cwd,
  baseCwd,
  defaultRoot,
  onCreated,
  onCancel,
}: {
  cwd: string;
  baseCwd: string;
  defaultRoot?: string;
  onCreated: (tree: Worktree) => void | Promise<void>;
  onCancel: () => void;
}) {
  const { branches } = useProjectBranchesState(baseCwd, true);
  const [name, setName] = useState("");
  const [base, setBase] = useState("HEAD");
  const [existing, setExisting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // The repo's `.watchman/worktree.json`: shown, and run only once approved.
  const [setup, setSetup] = useState<WorktreeSetupConfig | null>(null);
  const [setupProblem, setSetupProblem] = useState<string>();
  const [runSetup, setRunSetup] = useState(false);
  const [phase, setPhase] = useState<string>();
  useEffect(() => {
    let live = true;
    worktreeSetupConfig(baseCwd).then(
      (config) => {
        if (!live) return;
        setSetup(config);
        setRunSetup(config?.approved === true);
      },
      (reason: unknown) => {
        if (live) setSetupProblem(reasonText(reason));
      },
    );
    return () => {
      live = false;
    };
  }, [baseCwd]);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (existing) return;
    const frame = requestAnimationFrame(() => input.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [existing]);
  const localBranches = useMemo(
    () =>
      (branches?.branches ?? [])
        .filter((branch) => !branch.remote)
        .map((branch) => ({ value: branch.name, label: branch.name })),
    [branches],
  );
  const baseOptions = useMemo(
    () => [
      {
        value: "HEAD",
        label: `Current commit${branches?.current ? ` (${branches.current})` : ""}`,
        keywords: "HEAD current commit",
      },
      ...(branches?.branches ?? []).map((branch) => {
        const ref = branch.remote
          ? `${branch.remote}/${branch.name}`
          : branch.name;
        return { value: ref, label: ref };
      }),
    ],
    [branches],
  );
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !name.trim()) return;
    setBusy(true);
    setError(undefined);
    try {
      setPhase("Creating worktree…");
      const tree = await createWorktree(baseCwd, name.trim(), base, existing);
      if (setup && runSetup) {
        // The worktree stands either way; a setup that fails is reported.
        try {
          if (!setup.approved) await approveWorktreeSetup(baseCwd, setup.hash);
          setPhase("Running setup…");
          const failure = setupFailure(await runWorktreeSetup(baseCwd, tree.path));
          if (failure) throw new Error(failure);
        } catch (reason) {
          reportError(`worktree:setup:${tree.path}`, "Worktree created, but its setup failed", {
            say: "The worktree was created, but its setup steps did not finish. You can still open it and run the setup by hand.",
            details: reasonText(reason),
          });
        }
      }
      await onCreated(tree);
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
      setPhase(undefined);
    }
  };
  const field =
    "h-9 rounded-md border border-content/10 bg-background-base px-2.5 text-[13px] outline-none focus:border-content/25 disabled:opacity-50";
  return (
    <Modal
      title="Create worktree"
      size="sm"
      onClose={() => {
        if (!busy) onCancel();
      }}
    >
      <form
        className="flex flex-col gap-4 p-4"
        onSubmit={(e) => void submit(e)}
      >
        <p className="text-[12px] text-content/55">
          An independent working copy of {prettyCwd(cwd)}. Existing uncommitted
          changes stay in their current working copy.
        </p>
        <div className="flex flex-col gap-1.5 text-[12px] text-content/70">
          <span>Branch</span>
          <SearchableSelect
            label="Branch type"
            disabled={busy}
            value={existing ? "existing" : "new"}
            options={[
              { value: "new", label: "Create a new branch" },
              { value: "existing", label: "Use an existing local branch" },
            ]}
            onChange={(value) => {
              setExisting(value === "existing");
              setName("");
            }}
            searchPlaceholder="Search options…"
            layer={LAYER.dialogPopover}
          />
        </div>
        <div className="flex flex-col gap-1.5 text-[12px] text-content/70">
          <span>{existing ? "Existing branch" : "New branch name"}</span>
          {existing ? (
            <SearchableSelect
              label="Existing branch"
              value={name}
              disabled={busy}
              options={localBranches}
              onChange={setName}
              placeholder="Choose a branch…"
              searchPlaceholder="Search local branches…"
              emptyLabel="No matching local branches"
              layer={LAYER.dialogPopover}
            />
          ) : (
            <input
              ref={input}
              aria-label="New branch name"
              className={field}
              value={name}
              disabled={busy}
              placeholder="feature/my-task"
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </div>
        {!existing && (
          <div className="flex flex-col gap-1.5 text-[12px] text-content/70">
            <span>Start from</span>
            <SearchableSelect
              label="Start from"
              value={base}
              disabled={busy}
              options={baseOptions}
              onChange={setBase}
              searchPlaceholder="Search branches and refs…"
              layer={LAYER.dialogPopover}
            />
          </div>
        )}
        {defaultRoot && (
          <p className="break-all text-[11px] text-content/40">
            Created in {prettyCwd(defaultRoot)}
          </p>
        )}
        {setup && (setup.setup || setup.sharedDirectories.length > 0) && (
          <label className="flex items-start gap-2 text-[12px] text-content/70">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={runSetup}
              disabled={busy}
              onChange={(e) => setRunSetup(e.target.checked)}
            />
            <span className="min-w-0">
              <span className="block">Set up the new worktree</span>
              {setup.setup && (
                <code className="mt-1 block break-all rounded bg-content/5 px-1.5 py-1 text-[11px]">{setup.setup}</code>
              )}
              {setup.sharedDirectories.length > 0 && (
                <span className="mt-1 block text-[11px] text-content/50">
                  Links {setup.sharedDirectories.join(", ")} from the main checkout
                </span>
              )}
              <span className="mt-1 block text-[11px] text-content/40">
                {setup.approved
                  ? "Approved for this repository."
                  : "From .watchman/worktree.json in this repository. Ticking this approves it; any change to the file needs approving again."}
              </span>
            </span>
          </label>
        )}
        {setupProblem && (
          <p className="text-[11px] text-amber-300/80">
            The repository's setup can't be used: {setupProblem}
          </p>
        )}
        {error && (
          <p role="alert" className="text-[12px] text-red-400">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="btn btn-sm"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy || !name.trim()}
            className="btn btn-primary btn-sm"
          >
            {busy && <Loader className="size-3.5 animate-spin" />}
            {busy && phase ? phase : "Create worktree"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
