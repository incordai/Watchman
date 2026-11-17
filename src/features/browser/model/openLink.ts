import { openUrl } from "@tauri-apps/plugin-opener";
import { isWebClient } from "../../../platform/web/mode";
import { appLog } from "../../../shared/appLog";
import { loadOpenLinksInWatchman } from "../../settings/model/displayPrefs";
import { askForBrowserTab, linkPlace, OPEN_TAB_KNOWN_MS } from "./browserTabs";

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
 * system browser instead only when that setting is off, or in the phone/web
 * client (`platform/web/mode.ts` `isWebClient`: it has no Watchman Browser
 * window); when Watchman Browser refuses or fails, it is asked once more and
 * nothing else opens (the owner, 2026-11-17: our browser only). `mailto:` goes to the
 * system's mail app. Any other scheme (file:, javascript:, ...) opens nothing,
 * as these links never did: a reply must not open a file or a program.
 *
 * Sign-in flows (`account/model/cloudAuth.ts`, `plugins/ui/PluginSignIn.tsx`)
 * and store or GitHub-star prompts call `openUrl` themselves, not this: they
 * need the system browser, where the owner's accounts and cookies are.
 */
export async function openLink(url: string): Promise<LinkTarget> {
  const link = url.trim();
  const where = linkPlace(link);
  appLog("link.clicked", where);
  if (MAIL.test(link)) {
    await openInSystem(link, where);
    return "system";
  }
  if (!WEB.test(link)) {
    appLog("link.refused", `${where} (only web and mail links open)`);
    return "none";
  }
  if (!isWebClient() && loadOpenLinksInWatchman()) {
    // Our browser only (the owner, 2026-11-17: every link opens in Watchman, never Chrome or another
    // browser). A Watchman Browser that refuses, or a window that never makes the tab (on macOS a
    // click that did nothing at all), is asked once more; then nothing opens and the log says why.
    for (let ask = 1; ask <= LINK_ASKS; ask += 1) {
      try {
        const opening = await askForBrowserTab(link, "link");
        if (opening.how !== "unconfirmed") {
          appLog("link.opened", `${where} in=${opening.how === "tab" ? "watchman-tab" : "watchman-window"}`);
          return "watchman-browser";
        }
        appLog("link.unconfirmed", `${where} no Watchman tab opened within ${OPEN_TAB_KNOWN_MS} ms (ask ${ask} of ${LINK_ASKS})`);
      } catch (error) {
        appLog("link.failed", `${where} Watchman Browser: ${reasonWithout(error, link)} (ask ${ask} of ${LINK_ASKS})`);
        console.warn("Watchman Browser did not open the link:", error);
      }
    }
    appLog("link.not_opened", `${where} Watchman Browser did not open it; no other browser is used`);
    return "none";
  }
  await openInSystem(link, where);
  return "system";
}

/** How many times a link asks Watchman Browser before it gives up (never for another browser). */
const LINK_ASKS = 2;

/**
 * The system browser, with the outcome in the log: where it went, or why it did not
 * (and then the failure goes on to the caller as before).
 */
async function openInSystem(link: string, where: string): Promise<void> {
  try {
    await openUrl(link);
  } catch (error) {
    appLog("link.failed", `${where} system browser: ${reasonWithout(error, link)}`);
    throw error;
  }
  appLog("link.opened", `${where} in=system`);
}

/** Why something failed, with the link's own text taken out of it and cut short. */
function reasonWithout(error: unknown, link: string): string {
  const text = String(error instanceof Error ? error.message : error);
  return text.split(link).join("(link)").replace(/\s+/g, " ").slice(0, 160);
}
