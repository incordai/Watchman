import { invoke } from "@tauri-apps/api/core";

export type PhoneProject = {
  cwd: string;
  /** Sessions `sessions.list` shows for it. */
  sessions: number;
  updatedAt: number;
};

/**
 * Project folders, most recently used first. The phone has none of the
 * window's recent projects (those live in the window's own storage), so it
 * asks the server: `projects.list` in `src-tauri/src/runtime/methods.rs`,
 * reached through the bridge's `session_list_projects` route.
 */
export function listPhoneProjects(): Promise<PhoneProject[]> {
  return invoke<PhoneProject[]>("session_list_projects");
}
