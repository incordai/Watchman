import { sectionById, type SectionId } from "./phoneNav";

/**
 * A desktop page the phone can't reach yet: the bridge carries no command for
 * its data (`platform/web/bridge.ts` ROUTES), so the page says so plainly
 * rather than showing an empty list. Each is replaced by its real page as the
 * runtime gains the methods (`src-tauri/src/runtime/methods.rs`).
 */
const WHAT: Partial<Record<SectionId, string>> = {
  chat: "Ask anything outside a project, with answers grounded in your memory. It runs with the memory engine, so it joins the phone together with replying.",
  inbox: "Issues and pull requests from GitHub, GitLab, Linear, Jira and Azure DevOps that are waiting for you.",
  files: "Browse a project's files and read them.",
  changes: "What changed in each project and its worktrees, ready to review and merge.",
  memory: "What your agents remember about your work, searchable from the phone.",
  network: "Your machines and your team's, and how they are connected.",
};

export function PhoneSoon({ section }: { section: SectionId }) {
  const { label, icon: Icon } = sectionById(section);
  return (
    <div className="phone-scroll flex min-h-0 flex-1 flex-col justify-center overflow-y-auto px-5">
      <div className="phone-glass flex flex-col items-center gap-3 rounded-3xl px-6 py-8 text-center">
        <span className="flex size-14 items-center justify-center rounded-2xl bg-accent text-white shadow-[0_10px_24px_-12px_var(--color-accent)]">
          <Icon className="size-7" />
        </span>
        <h2 className="text-[18px] font-semibold">{label}</h2>
        <p className="text-[14px] leading-6 text-content/70">{WHAT[section]}</p>
        <p className="text-[12px] leading-5 text-content/45">
          It works in Watchman on your computer today, and comes to the phone in
          an update soon.
        </p>
      </div>
    </div>
  );
}
