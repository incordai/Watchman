import { lazySurface } from "../../../shared/ui/lazySurface";

/**
 * The working-tree review, loaded on demand. Shared by the Changes panel's
 * warmup (GitChangesPanel.tsx) and the file pane's first render
 * (files/ui/FilePane.tsx), so both use one import and a warmed review renders
 * without suspending.
 */
export const WorkingTreeDiffSurface = lazySurface(async () => {
  const module = await import("./WorkingTreeDiff");
  return { default: module.WorkingTreeDiff };
});
