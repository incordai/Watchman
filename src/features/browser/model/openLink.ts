import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { isWebClient } from "../../../platform/web/mode";
import { loadOpenLinksInWatchman } from "../../settings/model/displayPrefs";

/** Where `openLink` sent a link; `"none"` when it opened nothing. */
export type LinkTarget = "watchman-browser" | "system" | "none";

const WEB = /^https?:\/\/[^\s/]/i;
const MAIL = /^mailto:/i;

/**
 * Opens a link the owner clicked in a chat or a session. Every chat and
 * session link goes through here:
 * - `features/sessions/ui/AgentMarkdown.tsx` `MarkdownLink` (agent replies in
 *   sessions, the Chat window, team and console chats, document previews),
 * - `features/sessions/ui/UserLinkPreview.tsx` `openExternalLink` (link chips
 *   and their previews in the owner's own messages),
 * - `features/terminal/model/terminalLinks.ts` `openTerminalLink` (terminal).
 *
 * An http(s) link opens in Watchman Browser (`browser_open`, `src-tauri/src/
 * browser.rs`, whose `normalize_url` checks it again: a link in an agent's reply
 * is untrusted) unless Settings, Chat, "Open links in" says System browser
 * (`settings/model/displayPrefs.ts` `loadOpenLinksInWatchman`). It goes to the
 * system browser instead when that setting is off, in the phone/web client
 * (`platform/web/mode.ts` `isWebClient`: it has no Watchman Browser window), or
 * when Watchman Browser refuses or fails to open it. `mailto:` goes to the
 * system's mail app. Any other scheme (file:, javascript:, ...) opens nothing,
 * as these links never did: a reply must not open a file or a program.
 *
 * Sign-in flows (`account/model/cloudAuth.ts`, `plugins/ui/PluginSignIn.tsx`)
 * and store or GitHub-star prompts call `openUrl` themselves, not this: they
 * need the system browser, where the owner's accounts and cookies are.
 */
export async function openLink(url: string): Promise<LinkTarget> {
  const link = url.trim();
  if (MAIL.test(link)) {
    await openUrl(link);
    return "system";
  }
  if (!WEB.test(link)) return "none";
  if (!isWebClient() && loadOpenLinksInWatchman()) {
    try {
      await invoke<void>("browser_open", { url: link });
      return "watchman-browser";
    } catch (error) {
      console.warn("Watchman Browser did not open the link; using the system browser:", error);
    }
  }
  await openUrl(link);
  return "system";
}
