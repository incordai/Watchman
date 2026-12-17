// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  ALT,
  IS_MAC,
  IS_WIN,
  MOD,
  SHIFT,
} from "../../../platform/tauri/platform";
import {
  canonicalShortcut,
  isGlobalShortcut,
  QUICK_COMPOSER_DEFAULT_SHORTCUT,
  quickComposerShortcutLabel,
  shortcutFromKeyEvent,
  shortcutTokens,
} from "../../quick-composer/model/quickComposerShortcut";
import { readFlag, writeFlag } from "./storageFlags";
import { appSurface, type AppSurface } from "../../../platform/web/surface";

const SECTION_KEY = "watchman.settingsSection";

/**
 * Where Settings is drawn. "phone" is the web client (`platform/web/mode.ts`
 * `isWebClient`): the hosted phone app, or a browser on the computer's
 * network. It reaches the desktop only through the bridge
 * (`platform/web/bridge.ts` ROUTES and LOCAL), so a setting that acts on the
 * desktop window, or saves through a command the bridge does not carry, does
 * nothing there. Each section says whether it is shown there (`phone`), and
 * the rows of a shown section that are not are listed in
 * `PHONE_HIDDEN_SETTINGS`; `settingsControls.tsx` `Group` and `Row`, the
 * Settings menu and search all read them through `isSettingShown` and
 * `isSettingsSectionShown`. The app's other entry points follow the same rule
 * through `platform/web/surface.ts` PHONE_ENTRIES.
 */
export type SettingsSurface = AppSurface;

export function settingsSurface(): SettingsSurface {
  return appSurface();
}

export type SettingsSectionId =
  | "general"
  | "profile"
  | "dna"
  | "appearance"
  | "keybindings"
  | "phones"
  | "permissions"
  | "agents"
  | "chat"
  | "design"
  | "research"
  | "voice"
  | "gestures"
  | "local-models"
  | "providers"
  | "skills"
  | "plugins"
  | "guards"
  | "rules"
  | "account"
  | "services"
  | "project-sites"
  | "project-secrets"
  | "connectors"
  | "companies"
  | "team"
  | "inbox"
  | "worktrees"
  | "archive";

/** Rail buckets. Sections list in order under their group label. */
export type SettingsGroupId = "app" | "agents" | "workspace";

export const SETTINGS_GROUPS: { id: SettingsGroupId; label: string }[] = [
  { id: "app", label: "App" },
  { id: "agents", label: "Agents" },
  { id: "workspace", label: "Workspace" },
];

export type SettingsSection = {
  id: SettingsSectionId;
  group: SettingsGroupId;
  label: string;
  description: string;
  /** Extra words search matches the section on, beyond its label. */
  keywords?: string;
  /**
   * Shown on the phone (`SettingsSurface`). False where the page manages the
   * computer itself or saves through commands the bridge does not carry; the
   * reason is beside each one.
   */
  phone: boolean;
};

export const SETTINGS_SECTIONS: SettingsSection[] = [
  {
    id: "general",
    group: "app",
    label: "General",
    description:
      "The build you are running, how Watchman reaches you, and the panels it shows.",
    keywords: "version update sounds notifications notes rail",
    // Shown; its computer-only rows are in PHONE_HIDDEN_SETTINGS.
    phone: true,
  },
  {
    id: "profile",
    group: "app",
    label: "Profile",
    description:
      "Your personal profile, local Privacy Shield (what AI actually sees), Personal Vault, and non-custodial Web3 crypto wallets (BNB, ETH, Polygon, Base).",
    keywords:
      "profile name about me you personal country city place birthday date of birth job work interests privacy vault shield payment card link address passport id what ai sees crypto web3 wallet walletconnect trust metamask bnb eth polygon base",
    // Kept by the memory engine, which the phone reaches through the desktop.
    phone: true,
  },
  {
    id: "dna",
    group: "app",
    label: "DNA",
    description:
      "What Watchman knows about you and about each of your agents, field by field, with where each one came from and when. A lit base pair is a known field.",
    // Not "skills" (a User DNA field): that word finds the Skills page alone.
    keywords:
      "dna user agent helix template traits profile playbook strengths mistakes rules people family friends communication food drink travel hobbies gear driving places nightlife plans goals routines schedule work style tools pro",
    // Kept by the engine and synced desktop spaces (`prefsSync.ts`).
    phone: true,
  },
  {
    id: "appearance",
    group: "app",
    label: "Appearance",
    description:
      "Theme, tint, translucency, workspace layout, and conversation backgrounds.",
    keywords:
      "theme dark light color accent glass blur zoom scale wallpaper rail sidebar",
    // Theme, colours, pet and scale are the page's own; window glass, the
    // chat background and the collapsed rail are in PHONE_HIDDEN_SETTINGS.
    phone: true,
  },
  {
    id: "keybindings",
    group: "app",
    label: "Keybindings",
    description:
      "Every shortcut the workspace handles, from the app menu and the key handler.",
    keywords: "shortcut hotkey keyboard binding",
    // A phone has no keyboard shortcuts, and the overrides are saved to the
    // desktop window's menu (`keybindings_set_overrides`, not carried).
    phone: false,
  },
  {
    id: "gestures",
    group: "app",
    label: "Gestures",
    description:
      "Hand gestures, how the transparent Air Menu works, and what each hand pose or voice command does.",
    keywords: "gesture hand palm pinch fist pointing air menu spatial camera dwell minimize",
    phone: false,
  },
  {
    id: "phones",
    group: "app",
    label: "Phones & devices",
    description:
      "Open Watchman from a phone on the same network, and choose which phones and devices may connect.",
    keywords:
      "phone mobile tablet device token pair connect remote network wifi lan access revoke browser",
    // Shows "This phone" status and notifications on mobile; pairing stays on desktop.
    phone: true,
  },
  {
    id: "permissions",
    group: "app",
    label: "Permissions",
    description:
      "What this computer makes you allow before Watchman can use the microphone, work other apps, or see the screen.",
    keywords:
      "permission allow privacy microphone accessibility screen recording automation system events calendar contacts photos gallery documents files location geo weather security macos windows",
    // Desktop permission states are bridged read-only (`desk.permissionsStatus`).
    phone: true,
  },
  {
    id: "agents",
    group: "agents",
    label: "Agents",
    description:
      "How agents work for you: the heartbeat that keeps them going, how many sub-agents may run at once, roadmap continuation, how their questions reach you, and who runs the Orchestrator.",
    keywords:
      "agent agents heartbeat stall timeout retries fallback model nudge idle continue background job monitor test ci sub-agent subagent limit parallel max running roadmap milestone question popup card orchestrator worktree",
    // Synced live with desktop (`prefsSync.ts`) and Incode token limits (`providers.incodeTokenLimits*`).
    phone: true,
  },
  {
    id: "chat",
    group: "agents",
    label: "Chat",
    description:
      "How transcripts read, what the composer does with a follow-up, how files save, and how diffs open.",
    keywords:
      "transcript composer prompt message diff review layout format save editor",
    // How the phone's own transcript and composer behave; format on save is
    // in PHONE_HIDDEN_SETTINGS.
    phone: true,
  },
  {
    id: "design",
    group: "agents",
    label: "Design",
    description:
      "Separate Studio model lists and defaults for Image, Video, 3D, Audio, and the Design prompt director.",
    keywords:
      "design studio models image video 3d audio mascot fal atlas runware flux kling veo trellis minimax auto-direct",
    // Studio model lists sync live between desktop and mobile (`prefsSync.ts`).
    phone: true,
  },
  {
    id: "research",
    group: "agents",
    label: "Research",
    description:
      "What Chat's Research mode plans with, which recent community sources it searches, and how far back.",
    keywords:
      "research web search reddit hacker news youtube polymarket github sources model days window depth last 30 days",
    // Synced live with desktop (`prefsSync.ts`) and research keys (`research.sync`).
    phone: true,
  },
  {
    id: "voice",
    group: "agents",
    label: "Voice",
    description:
      "The speech model the Incord engine uses for the chat box's microphone, and how dictation behaves.",
    keywords: "voice microphone mic dictation speech talk transcribe model download language teach train accent commands",
    // The engine's speech model, reached through the desktop, and the phone's own voices.
    phone: true,
  },
  {
    id: "local-models",
    group: "agents",
    label: "Local models",
    description:
      "The models that run on this computer: what each is for, which version is installed, and the speech model choice.",
    keywords:
      "local models search embedder reranker rag mini llm language speech voice text recognition ocr q4 q8 quality download disk size precision restart engine",
    // Bridged through `localModels.*` (`runtime/mobile_settings.rs`).
    phone: true,
  },
  {
    id: "providers",
    group: "agents",
    label: "Providers",
    description:
      "Provider accounts, agent CLIs Watchman can drive, multi-key Gemini/OpenAI/free API pools with serial fallback, and the model new sessions start with.",
    keywords:
      "account sign in login model harness claude codex gemini openai chatgpt api key pool free paid rpm rpd daily limit 429 serial fallback openrouter anthropic zai cli default hooks",
    // API keys, accounts, fallback pools, and defaults bridged via `providers.*` + `prefsSync.ts`.
    phone: true,
  },
  {
    id: "skills",
    group: "agents",
    label: "Skills",
    description:
      "Discover and manage file skills from project, personal, and harness folders.",
    keywords: "skill instructions prompt",
    // The engine's skill store (`skills/model/skillStore.ts`), reached through the desktop.
    phone: true,
  },
  {
    id: "plugins",
    group: "agents",
    label: "Plugins",
    description:
      "Install, update and remove Claude Code plugins from Anthropic's official marketplace.",
    keywords:
      "plugin claude code marketplace official install uninstall enable disable update extension",
    // Bridged through `plugins.*` (`runtime/mobile_extras.rs`).
    phone: true,
  },
  {
    id: "guards",
    group: "agents",
    label: "Guards",
    description:
      "Checks every risky action an agent attempts before it runs: strict, or allowed without asking.",
    keywords:
      "guard enforcement autopilot owner approval popups unattended hard blocks strict allow block git push delete deploy sudo safety",
    // The engine's guards, reached through the desktop.
    phone: true,
  },
  {
    id: "rules",
    group: "agents",
    label: "Rules",
    description:
      "The working rules Incord delivers to every agent, and when each one is sent.",
    keywords: "rule global directive instruction always pinned action incord memory",
    // The engine's rules, reached through the desktop.
    phone: true,
  },
  {
    id: "account",
    group: "workspace",
    label: "Account",
    description:
      "Cloud sync to your Incord account, the MCP connector other apps use, the memory engine, and the embedding model.",
    keywords:
      "account incord cloud sync link unlink sign out connector mcp url engine status health embedding embed model pace backlog",
    // The computer's own account and engine: signing in listens on the
    // computer's loopback (cloud_oauth_*), and linking, signing out and
    // repairing the engine are its commands, none of them carried.
    phone: false,
  },
  {
    id: "services",
    group: "workspace",
    label: "Services",
    description:
      "Everything Watchman works with on this machine: the Incord services and whether each is connected, the software and the AI providers and whether each is installed. Data moves along a line only while its service is connected or its program installed.",
    keywords:
      "services service incord inmem memory incode inbrowse browser inagent insi inveda inlang manthan connected connection status software git blender ai providers claude codex copilot antigravity agy installed",
    // Desktop service & CLI health bridged via `services.*`, `inagent.status`, and `engine.request`.
    phone: true,
  },
  {
    id: "project-sites",
    group: "workspace",
    label: "Project sites",
    description:
      "Run a project's website from Watchman, open it by a link named after the project, and open it on your phone over the same Wi-Fi.",
    keywords:
      "project sites site website link run start dev server localhost phone wifi wi-fi qr code lan network preview",
    // Bridged through `projectSites.*` (`runtime/mobile_extras.rs`).
    phone: true,
  },
  {
    id: "project-secrets",
    group: "workspace",
    label: "Secrets",
    description:
      "Each project's passwords, API keys and tokens, kept in your system's credential store. Commands Watchman starts in the project get them as environment variables; agents use them and never see a value.",
    keywords: "secrets secret password passwords api key keys token tokens env environment variable credential keychain vault hide",
    // Project secret names and write-only saves bridged via `secrets.*`.
    phone: true,
  },
  {
    id: "connectors",
    group: "workspace",
    label: "Connectors",
    description:
      "Sign in once to a database, mailbox, GitHub, X or LinkedIn. Companies use connectors to fill their memory; agents to reach the account.",
    keywords:
      "connector connectors data source ingest ingestion database sqlite postgres mysql email gmail imap github x twitter linkedin telegram whatsapp discord calendar login sign in live sync watch draft reply autonomous assistant permissions",
    // API/credential connectors, testing, uses, and agent mail bridged via `connectors.*` & `agentMail.*`.
    phone: true,
  },
  {
    id: "companies",
    group: "workspace",
    label: "Companies",
    description:
      "Create companies and their departments, each with its own memory, and choose the connectors that fill it.",
    keywords:
      "company companies department departments organisation organization business memory connectors used",
    // Kept by the engine, reached through the desktop.
    phone: true,
  },
  {
    id: "team",
    group: "workspace",
    label: "Team",
    description:
      "Create and join teams, manage members, keys and folder sync, and this device's owner key.",
    keywords:
      "team create join invite member role owner key device node sync pair share folder p2p peer crew merge",
    // Kept by the engine (`team/model/teamEngine.ts`), reached through the desktop.
    phone: true,
  },
  {
    id: "inbox",
    group: "workspace",
    label: "Inbox",
    description:
      "Manage Inbox services and notification preferences for each project.",
    keywords:
      "github gitlab linear jira atlassian azure devops connect token integration",
    // Linear, Jira, GitLab, and Azure DevOps credentials bridged via `*.setToken` / `*.setConfig`.
    phone: true,
  },
  {
    id: "archive",
    group: "workspace",
    label: "Archive",
    description: "Projects and conversations you have archived.",
    keywords: "archived restore delete hidden",
    // sessions.setArchived and sessions.delete are carried.
    phone: true,
  },
  {
    id: "worktrees",
    group: "workspace",
    label: "Worktrees",
    description: "Manage additional worktrees for each project.",
    keywords: "git branch worktree working copy project create delete",
    // worktrees.list / create / remove are carried, and the switches are the phone's own.
    phone: true,
  },
];

/**
 * The rows and cards of a shown section that the phone leaves out, by their
 * `SETTINGS_INDEX` id (or the card's `Group` id), with the reason. Each acts on
 * the desktop window or saves through a command the bridge does not carry.
 */
export const PHONE_HIDDEN_SETTINGS: Readonly<Record<string, string>> = {
  // General
  // The About card stays on the phone for its Incord links (`SettingsView.tsx` GeneralPage).
  update: "Updates install on the computer; the phone always runs the computer's version.",
  notifications:
    "Native notifications (notification_permission, not carried); the phone's own are turned on in its setup.",
  "quick-composer": "A global shortcut on the computer's keyboard.",
  autostart: "Starts Watchman with the computer (autostart_*, not carried).",
  "close-to-tray": "The desktop window's close button.",
  "minimize-to-bar": "The desktop window's minimize button.",
  "hand-gestures": "Desktop camera hand-gesture wake for the transparent Air Menu.",
  uninstall: "Disconnecting agents and uninstalling runs on this computer only.",
  // Appearance
  translucency: "Window glass over the computer's desktop.",
  "sidebar-opacity": "Window glass over the computer's desktop.",
  blur: "Window glass over the computer's desktop.",
  "main-pane-glass": "Window glass over the computer's desktop.",
  "chat-background": "The image is saved on the computer (save_chat_background, not carried).",
  "collapsed-project-rail": "The phone opens the rail as a drawer; it never collapses to icons.",
  // Chat
  "open-links": "The phone has no Watchman Browser; its links open in the phone's own browser.",
  "browser-auto-snapshot": "The phone has no Watchman Browser tab to take a snapshot of.",
};

export function isSettingsSectionShown(
  id: SettingsSectionId,
  surface: SettingsSurface = settingsSurface(),
): boolean {
  if (surface === "desktop") return true;
  return SETTINGS_SECTIONS.find((section) => section.id === id)?.phone === true;
}

/** Whether a row or card (`settingsControls.tsx` `Row`, `Group`) is drawn on `surface`. */
export function isSettingShown(
  id: string,
  surface: SettingsSurface = settingsSurface(),
): boolean {
  return (
    surface === "desktop" || !Object.prototype.hasOwnProperty.call(PHONE_HIDDEN_SETTINGS, id)
  );
}

/** `id` when it is shown on `surface`, else the default page (shown everywhere). */
export function shownSettingsSection(
  id: SettingsSectionId,
  surface: SettingsSurface = settingsSurface(),
): SettingsSectionId {
  return isSettingsSectionShown(id, surface) ? id : SETTINGS_SECTION_DEFAULT;
}

export function settingsSectionsByGroup(surface: SettingsSurface = settingsSurface()): {
  id: SettingsGroupId;
  label: string;
  sections: SettingsSection[];
}[] {
  return SETTINGS_GROUPS.map((group) => ({
    ...group,
    sections: SETTINGS_SECTIONS.filter(
      (section) => section.group === group.id && isSettingsSectionShown(section.id, surface),
    ),
  })).filter((group) => group.sections.length > 0);
}

/**
 * One searchable control. `id` is the row's `data-setting-id` in SettingsView,
 * which is also what Settings scrolls to when it opens on an anchor.
 */
export type SettingsEntry = {
  id: string;
  section: SettingsSectionId;
  label: string;
  keywords?: string;
};

export const SETTINGS_INDEX: SettingsEntry[] = [
  {
    id: "session-capture",
    section: "chat",
    label: "Session log",
    keywords: "session log capture memory engine send keep delete transcript chat history",
  },
  {
    id: "session-capture-send",
    section: "chat",
    label: "Send the full session log to memory",
    keywords: "session log capture memory engine send record transcript chat history incord",
  },
  {
    id: "session-capture-keep",
    section: "chat",
    label: "Keep the log in Watchman for",
    keywords: "session log capture memory delete keep days idle retention clean up chat history",
  },
  {
    id: "agent-heartbeat",
    section: "agents",
    label: "Heartbeat",
    keywords: "heartbeat interval minutes nudge idle continue background job monitor test ci stuck blocked card",
  },
  {
    id: "heartbeat-idle-timeout",
    section: "agents",
    label: "Idle stall timeout",
    keywords: "heartbeat idle timeout stall seconds minutes smart activity watcher extend",
  },
  {
    id: "heartbeat-extend-step",
    section: "agents",
    label: "Activity extension step",
    keywords: "heartbeat extend step seconds minutes activity progress timer",
  },
  {
    id: "heartbeat-stall-retries",
    section: "agents",
    label: "Retries before failover",
    keywords: "heartbeat stall retries retry attempt kill failover fallback model",
  },
  {
    id: "heartbeat-fallback-model",
    section: "agents",
    label: "Fallback model on stall",
    keywords: "heartbeat fallback model stall failover reallocate backup",
  },
  {
    id: "agent-memory",
    section: "agents",
    label: "Agents running now",
    keywords: "memory ram usage process tree mb gb agent helpers tool servers",
  },
  {
    id: "machine-memory",
    section: "agents",
    label: "This machine's free memory",
    keywords: "memory ram free available swap computer",
  },
  {
    id: "subagent-limit",
    section: "agents",
    label: "Sub-agents at once",
    keywords: "sub-agent subagent limit parallel max running workers worktree build slower",
  },
  {
    id: "roadmap-continuation",
    section: "agents",
    label: "Roadmap continuation",
    keywords: "roadmap milestone continue keep going automatic next",
  },
  {
    id: "question-popups",
    section: "agents",
    label: "Agent questions as popup cards",
    keywords: "question ask popup card multiple choice options answer",
  },
  {
    id: "incode-max-tokens",
    section: "agents",
    label: "Reply token limit",
    keywords: "incode max_tokens reply output tokens 30k 50k 100k unlimited slider code",
  },
  {
    id: "incode-sub-max-tokens",
    section: "agents",
    label: "Sub-agent reply token limit",
    keywords: "incode sub_max_tokens sub-agent subagent output tokens 30k 50k 100k max unlimited slider",
  },
  {
    id: "chat-max-tokens",
    section: "agents",
    label: "Chat reply token limit",
    keywords: "incode chat_max_tokens chat reply output tokens 8k 16k 30k 50k max unlimited slider",
  },
  {
    id: "incode-context-window",
    section: "agents",
    label: "Auto-compact context window",
    keywords: "incode context_window compact context tokens 128k 200k 500k 1m unlimited",
  },
  {
    id: "incode-max-steps",
    section: "agents",
    label: "Tool steps per turn",
    keywords: "incode max_steps tool calls rounds per turn 40 80 150 300 unlimited",
  },
  {
    id: "incode-keep-tool-turns",
    section: "agents",
    label: "Unfolded code-read turns",
    keywords: "incode keep_tool_turns fold tool outputs full file read code turns unlimited",
  },
  {
    id: "incode-cli-fold",
    section: "agents",
    label: "CLI context fold threshold",
    keywords: "incode cli_fold_at_percent cli context fold percent unlimited",
  },
  {
    id: "design-assistant-model",
    section: "design",
    label: "Design chat & prompt director",
    keywords: "design studio chat planner auto-direct director llm model",
  },
  {
    id: "design-image-default",
    section: "design",
    label: "Default image model",
    keywords: "design studio default image mascot character edit model flux recraft seedream",
  },
  {
    id: "design-image-models",
    section: "design",
    label: "Enabled image models",
    keywords: "design studio image models enable toggle list fal atlas runware",
  },
  {
    id: "design-video-default",
    section: "design",
    label: "Default video model",
    keywords: "design studio default video cinematic marketing viral model kling veo wan",
  },
  {
    id: "design-video-models",
    section: "design",
    label: "Enabled video models",
    keywords: "design studio video models enable toggle list",
  },
  {
    id: "design-3d-default",
    section: "design",
    label: "Default 3D model",
    keywords: "design studio default 3d glb mesh model trellis hunyuan",
  },
  {
    id: "design-audio-default",
    section: "design",
    label: "Default audio model",
    keywords: "design studio default audio music song voiceover model",
  },
  {
    id: "design-other-models",
    section: "design",
    label: "Enabled 3D & audio models",
    keywords: "design studio 3d audio models enable toggle list",
  },
  {
    id: "design-custom-model",
    section: "design",
    label: "Add custom studio model",
    keywords: "design studio custom model id add fal atlas runware",
  },
  // The orchestrator's roles (`ui/OrchestratorRolesSettings.tsx`): for each agent that can lead, which agent, model and
  // effort plans, builds and reads code.
  {
    id: "orchestrator-lead",
    section: "agents",
    label: "Lead",
    keywords: "orchestrator orchestration lead claude codex antigravity agy setup per agent cross company",
  },
  {
    id: "orchestrator-planner",
    section: "agents",
    label: "Planner and checker",
    keywords: "orchestrator orchestration planner checker plan roadmap modules documents model effort role",
  },
  {
    id: "orchestrator-builder",
    section: "agents",
    label: "Builder",
    keywords: "orchestrator orchestration builder build module worker sub-agent model effort high low role",
  },
  {
    id: "orchestrator-reader",
    section: "agents",
    label: "Code reader",
    keywords: "orchestrator orchestration code reader read comment topic orphan cheap fast model effort low role",
  },
  {
    id: "browser-auto-snapshot",
    section: "chat",
    label: "Auto snapshot after UI changes",
    keywords: "browser watchman browser screenshot picture preview dev server localhost ui change agent console errors file kinds",
  },
  {
    id: "auto-worktree",
    section: "agents",
    label: "A second agent gets its own worktree",
    keywords: "git worktree automatic isolate parallel agents same code current checkout new",
  },
  {
    id: "agy-sandbox",
    section: "agents",
    label: "Set up the sandbox",
    keywords: "sandbox antigravity agy insbx administrator admin permission confine worker edits supervised auto windows",
  },
  {
    id: "clean-finished-worktrees",
    section: "worktrees",
    label: "Remove finished worktrees",
    keywords: "git worktree cleanup delete merged automatic tidy",
  },
  {
    id: "project-worktrees",
    section: "worktrees",
    label: "Project worktrees",
    keywords: "git branch working copy create delete manage",
  },
  {
    id: "update",
    section: "general",
    label: "Version",
    keywords: "update upgrade release what's new build changelog",
  },
  {
    id: "social",
    section: "general",
    label: "Incord",
    keywords: "about github x twitter linkedin youtube social follow news",
  },
  {
    id: "uninstall",
    section: "general",
    label: "Disconnect & Uninstall",
    keywords: "uninstall remove disconnect agents hooks restore backup codex claude cleanup",
  },
  {
    // Let Settings search reveal the font slider directly in General.
    id: "font-size",
    section: "general",
    label: "Font size",
    keywords: "text typography accessibility larger smaller",
  },
  {
    id: "sounds",
    section: "general",
    label: "Sounds",
    keywords: "audio cue chime mute volume",
  },
  {
    id: "notifications",
    section: "general",
    label: "Notifications",
    keywords: "notify alert toast permission reminder background",
  },
  {
    id: "autostart",
    section: "general",
    label: "Start with your computer",
    keywords: "autostart login startup boot launch open at login run on start",
  },
  {
    id: "spoken-notifications",
    section: "general",
    label: "Spoken notifications",
    keywords: "voice speak read aloud tts approval decision proxy notification",
  },
  {
    id: "notification-voice",
    section: "general",
    label: "Notification voice",
    keywords: "voice speaker tts text to speech engine system notification",
  },
  {
    id: "notes",
    section: "general",
    label: "Notes",
    keywords: "notebook markdown rail scratchpad",
  },
  {
    id: "autosave",
    section: "general",
    label: "Autosave",
    keywords: "save files automatically editor",
  },
  ...(IS_MAC
    ? [
        {
          id: "quick-composer",
          section: "general" as const,
          label: "Quick composer",
          keywords: "spotlight global shortcut hotkey floating prompt anywhere",
        },
      ]
    : []),
  {
    id: "working-agents",
    section: "general",
    label: "Working agents",
    keywords: "live running sessions rail card",
  },
  {
    id: "file-tabs",
    section: "general",
    label: "File tabs",
    keywords: "editor open top workspace normal session pane beside chat",
  },
  {
    id: "tab-animations",
    section: "general",
    label: "Tab animations",
    keywords: "motion open close resize transition",
  },
  ...(IS_WIN
    ? [
        {
          id: "close-to-tray",
          section: "general" as const,
          label: "Close to tray",
          keywords: "minimize background quit exit window taskbar windows",
        },
      ]
    : []),
  {
    id: "minimize-to-bar",
    section: "general",
    label: "Minimize to a floating bar",
    keywords: "minimize floating bar widget mini taskbar dock desktop restore",
  },
  {
    id: "hand-gestures",
    section: "general",
    label: "Hand gestures",
    keywords: "hand gesture palm pinch fist air menu spatial camera wake minimize",
  },
  {
    id: "gestures-enabled",
    section: "gestures",
    label: "Hand gestures",
    keywords: "gesture hand palm pinch fist air menu spatial camera wake minimize",
  },
  {
    id: "gestures-dwell",
    section: "gestures",
    label: "Point hold-to-open speed",
    keywords: "dwell speed hold pointer finger hover open timing",
  },
  {
    id: "gestures-model",
    section: "gestures",
    label: "On-device hand model",
    keywords: "mediapipe hand landmarker model download reload offline camera",
  },
  {
    id: "theme",
    section: "appearance",
    label: "Theme",
    keywords: "dark light system appearance mode",
  },
  {
    id: "accent-color",
    section: "appearance",
    label: "Accent color",
    keywords: "highlight bubble send button tint",
  },
  {
    id: "pet",
    section: "appearance",
    label: "Pet",
    keywords: "mascot character sprite kai runner buddy companion",
  },
  {
    id: "background-dots",
    section: "appearance",
    label: "Background dots",
    keywords: "dots grid pixels background hover effect pattern motion",
  },
  {
    id: "hue",
    section: "appearance",
    label: "Hue",
    keywords: "tint color chrome",
  },
  {
    id: "saturation",
    section: "appearance",
    label: "Saturation",
    keywords: "tint color neutral grey gray",
  },
  {
    id: "dark-lightness",
    section: "appearance",
    label: "Dark-mode lightness",
    keywords: "black brightness contrast background",
  },
  {
    id: "translucency",
    section: "appearance",
    label: "Translucency",
    keywords: "glass translucent transparency see through desktop",
  },
  {
    id: "sidebar-opacity",
    section: "appearance",
    label: "Sidebar opacity",
    keywords: "glass translucent transparency vibrancy",
  },
  {
    id: "blur",
    section: "appearance",
    label: "Blur radius",
    keywords: "glass translucent vibrancy backdrop",
  },
  {
    id: "main-pane-glass",
    section: "appearance",
    label: "Main pane glass",
    keywords: "translucent transparency body window",
  },
  {
    id: "interface-scale",
    section: "appearance",
    label: "Interface scale",
    keywords: "zoom font size bigger smaller ui",
  },
  {
    id: "collapsed-project-rail",
    section: "appearance",
    label: "Collapsed project rail",
    keywords: "sidebar compact icons hidden navigation layout",
  },
  {
    id: "show-excluded-files",
    section: "appearance",
    label: "Show excluded files",
    keywords: "explorer gitignore ignored hidden files tree",
  },
  {
    id: "chat-background",
    section: "appearance",
    label: "Chat background",
    keywords: "wallpaper image picture opacity backdrop",
  },
  {
    id: "transcript-layout",
    section: "chat",
    label: "Transcript layout",
    keywords: "full width chat bubble message",
  },
  {
    id: "anchor-prompts",
    section: "chat",
    label: "Anchor prompts to top",
    keywords: "scroll position sticky message",
  },
  {
    id: "paced-reveal",
    section: "chat",
    label: "Smooth text reveal",
    keywords: "streaming pacing immediate latency performance animation",
  },
  {
    id: "read-attachments",
    section: "chat",
    label: "Read attachments on this computer",
    keywords: "attachment file upload pdf document image video audio ocr transcribe decode tokens cost cheap",
  },
  {
    id: "open-links",
    section: "chat",
    label: "Open links in",
    keywords: "watchman browser system default chrome safari web link url click",
  },
  {
    id: "chat-agent-tools",
    section: "chat",
    label: "Let the agent use its own tools",
    keywords: "chat web search fetch browse internet claude codex antigravity agy cli tools",
  },
  {
    id: "chat-incord-tools",
    section: "chat",
    label: "Use Incord tools",
    keywords: "chat incord agent tools coming soon",
  },
  { id: "local-model-search", section: "local-models", label: "Memory embedder and reranker version", keywords: "local model search memory embedder reranker rag q4 download disk restart" },
  { id: "local-model-language", section: "local-models", label: "Mini LLM version", keywords: "local model mini llm language q4 download disk" },
  { id: "local-model-speech", section: "local-models", label: "Speech to text version", keywords: "local model speech dictation microphone fast small both download disk" },
  { id: "local-model-voice", section: "local-models", label: "Voice (text to speech) model", keywords: "local model voice text to speech read aloud status" },
  { id: "local-model-text", section: "local-models", label: "Text recognition (OCR) model", keywords: "local model text recognition ocr images screenshots status" },
  {
    id: "research-model-cli",
    section: "research",
    label: "Research model",
    keywords: "research model agent cli tab claude codex antigravity agy copilot incode local mini manthan automatic effort",
  },
  { id: "research-model", section: "research", label: "Research model and effort", keywords: "research model effort automatic" },
  { id: "research-source-web", section: "research", label: "Web", keywords: "research source search engine" },
  { id: "research-source-reddit", section: "research", label: "Reddit", keywords: "research source threads comments" },
  { id: "research-source-hackernews", section: "research", label: "Hacker News", keywords: "research source hn stories" },
  { id: "research-source-youtube", section: "research", label: "YouTube", keywords: "research source videos captions transcripts" },
  { id: "research-source-polymarket", section: "research", label: "Polymarket", keywords: "research source prediction markets odds" },
  { id: "research-source-github", section: "research", label: "GitHub", keywords: "research source issues pull requests" },
  { id: "research-source-x", section: "research", label: "X", keywords: "research source twitter posts" },
  { id: "research-source-news", section: "research", label: "News", keywords: "research source news articles headlines" },
  { id: "research-source-markets", section: "research", label: "Markets", keywords: "research source stocks equities markets finance" },
  { id: "research-source-crypto", section: "research", label: "Crypto", keywords: "research source cryptocurrency tokens blockchain" },
  { id: "research-source-edgar", section: "research", label: "SEC EDGAR", keywords: "research source sec filings edgar 10-k 10-q" },
  { id: "research-source-docs", section: "research", label: "Docs", keywords: "research source documentation papers reference" },
  { id: "research-news-category", section: "research", label: "News category", keywords: "research news category topic filter" },
  { id: "research-connector-reddit", section: "research", label: "Reddit account for research", keywords: "connector login api client id secret" },
  { id: "research-connector-x", section: "research", label: "X account for research", keywords: "connector twitter login api bearer token" },
  { id: "research-connector-github", section: "research", label: "GitHub account for research", keywords: "connector token" },
  { id: "research-web-search", section: "research", label: "Research web search", keywords: "perplexity exa google brave tavily serpapi jina api key provider paid quota limit" },
  { id: "research-window", section: "research", label: "Research time window", keywords: "days last 30 7 14 90 recent" },
  { id: "research-depth", section: "research", label: "Research depth", keywords: "quick default deep" },
  {
    id: "connector-assistant-permissions",
    section: "connectors",
    label: "Assistant permissions",
    keywords:
      "watch draft reply autonomous assistant whatsapp gmail email x github linkedin telegram discord calendar permissions earned autonomy auto-reply",
  },
  {
    id: "follow-up",
    section: "chat",
    label: "Follow-up behavior",
    keywords: "queue steer interrupt send while running",
  },
  {
    id: "cache-expiry",
    section: "agents",
    label: "Before the cache expires",
    keywords: "cache prompt cache expire cold warm handoff clear compact auto 55 minutes cost",
  },
  {
    id: "wag-issuer",
    section: "agents",
    label: "Workload Authorization Grant (WAG) Issuer",
    keywords: "wag workload authorization grant identity agent jwt ed25519 jwks okta auth0 entra keycloak cloudflare idp oauth token exchange",
  },
  {
    id: "wag-jwks",
    section: "agents",
    label: "Public JWKS (Ed25519 / EdDSA)",
    keywords: "jwks well-known openid-configuration public key rotate ed25519 wag",
  },
  {
    id: "wag-token-endpoint",
    section: "agents",
    label: "Built-in Auth Server (RFC 8693 / RFC 7523)",
    keywords: "oauth token exchange rfc 8693 jwt bearer mcp access token wag",
  },
  {
    id: "coverage-tools",
    section: "agents",
    label: "Watchman's terminal, browser and research",
    keywords: "every agent provider covered codex antigravity cursor opencode tools app cli",
  },
  {
    id: "coverage-memory",
    section: "agents",
    label: "Memory per agent",
    keywords: "every agent provider covered ram counted opencode terminal",
  },
  {
    id: "coverage-cache",
    section: "agents",
    label: "Cache lifetime",
    keywords: "every agent provider covered prompt cache lifetime documented reported unknown",
  },
  {
    id: "model-controls",
    section: "chat",
    label: "Model controls",
    keywords:
      "effort thinking reasoning fast service tier model picker composer",
  },
  {
    id: "composer-mascot",
    section: "chat",
    label: "Composer mascot",
    keywords: "runner animation coin fun",
  },
  {
    id: "minibar-pet",
    section: "chat",
    label: "Pet on the minimized bar",
    keywords: "mascot minibar floating bar agents animation",
  },
  {
    id: "minibar-pet-toggle",
    section: "chat",
    label: "Pet show/hide button on the bar",
    keywords: "mascot minibar eye button",
  },
  {
    id: "minibar-grip",
    section: "chat",
    label: "Drag handle on the bar",
    keywords: "minibar grip move drag",
  },
  {
    id: "format-on-save",
    section: "chat",
    label: "Format on save",
    keywords: "prettier quotes editor save format",
  },
  {
    id: "diff-view",
    section: "chat",
    label: "Diff view",
    keywords: "unified editor review changes working tree",
  },
  {
    id: "empty-session-games",
    section: "chat",
    label: "Empty session games",
    keywords: "pacman snake chess blocks falling arcade grid fun",
  },
  {
    id: "agent-clis",
    section: "providers",
    label: "Agent CLIs",
    keywords: "codex incode incord opencode cursor grok pi omp fx hermes antigravity binary path",
  },
  // Every job's model on Settings › Agents, a tab per agent CLI, Local and Manthan, as the orchestrator's (the owner,
  // 2026-11-20; `AgentModelsSettings.tsx`).
  {
    id: "job-models-cli",
    section: "agents",
    label: "Job models",
    keywords:
      "job models agent cli tab claude codex antigravity agy copilot incode local mini manthan auditor insi proxy prompt reader request topic title job dream cycle model effort",
  },
  {
    id: "job-model-background",
    section: "agents",
    label: "Background jobs",
    keywords:
      "background model title generation commit message branch worktree name pull request fast small",
  },
  {
    id: "job-model-titles",
    section: "agents",
    label: "Titles and prompt reader",
    keywords: "prompt reader request topic title job dream cycle memory engine model effort",
  },
  // A tab per agent CLI, Local and Manthan (the owner, 2026-11-20; `SubagentSettings.tsx`).
  {
    id: "subagents-cli",
    section: "agents",
    label: "Subagents",
    keywords:
      "subagent sub agent agent tool task helper multi_agent spawn invoke tab claude codex antigravity agy gemini copilot incode local manthan",
  },
  {
    id: "subagents",
    section: "agents",
    label: "Subagents on the agent shown",
    keywords: "subagent sub agent model effort reasoning low medium high off on",
  },
  // A tab per agent CLI, Local and Manthan (the owner, 2026-11-20; `BtwSettings.tsx`).
  {
    id: "btw-cli",
    section: "agents",
    label: "Side questions (/btw)",
    keywords: "btw side question aside tab claude codex antigravity agy gemini copilot incode local manthan",
  },
  {
    id: "btw",
    section: "agents",
    label: "Side questions on the agent shown",
    keywords: "btw side question aside model effort read only research",
  },
  {
    id: "provider-accounts",
    section: "providers",
    label: "Provider accounts",
    keywords:
      "account sign in login rename remove delete credentials profile usage limit quota exhausted",
  },
  {
    id: "show-remaining-usage",
    section: "providers",
    label: "Show remaining usage",
    keywords: "usage limit meter bar left used quota percent",
  },
  {
    id: "mask-emails",
    section: "providers",
    label: "Mask account emails",
    keywords: "email privacy blur hide screenshot account",
  },
  {
    id: "claude-hooks",
    section: "providers",
    label: "Claude Code hooks",
    keywords: "pretooluse settings.json block command notification",
  },
  {
    id: "claude-delivery",
    section: "providers",
    label: "How agents reach Incord",
    keywords: "incord mod plugin hooks memory guard claude code codex antigravity cursor windsurf opencode agents on off delivery",
  },
  {
    id: "project-notifications",
    section: "inbox",
    label: "Project notifications",
    keywords: "mute resume sounds banners reminders categories",
  },
  {
    id: "github",
    section: "inbox",
    label: "GitHub",
    keywords: "gh cli connect pull request sign in",
  },
  {
    id: "gitlab",
    section: "inbox",
    label: "GitLab",
    keywords: "token self-managed merge request connect",
  },
  {
    id: "azuredevops",
    section: "inbox",
    label: "ADO",
    keywords: "azure devops boards repos pull request pat organization connect",
  },
  {
    id: "jira",
    section: "inbox",
    label: "Jira",
    keywords: "atlassian cloud site email api token issues projects connect",
  },
  {
    id: "linear",
    section: "inbox",
    label: "Linear",
    keywords: "api key issues teams connect",
  },
  {
    id: "show-archived",
    section: "archive",
    label: "Show archived in the sidebar",
    keywords: "hidden conversations list",
  },
];

export type SettingsSearchResult = {
  section: SettingsSectionId;
  sectionLabel: string;
  /** Row to scroll to, or `null` when the whole section matched. */
  settingId: string | null;
  label: string;
};

/** Ranks a label/keyword pair against a lowercased needle; `null` means no match. */
function matchScore(
  needle: string,
  label: string,
  keywords?: string,
): number | null {
  const lower = label.toLowerCase();
  if (lower.startsWith(needle)) return 0;
  if (lower.includes(needle)) return 1;
  if (keywords?.toLowerCase().includes(needle)) return 2;
  return null;
}

/** Individual settings first, then whole sections, so a row wins its own name. */
export function searchSettings(
  query: string,
  limit = 8,
  surface: SettingsSurface = settingsSurface(),
): SettingsSearchResult[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const scored: { score: number; result: SettingsSearchResult }[] = [];

  for (const entry of SETTINGS_INDEX) {
    if (!isSettingsSectionShown(entry.section, surface) || !isSettingShown(entry.id, surface)) {
      continue;
    }
    const score = matchScore(needle, entry.label, entry.keywords);
    if (score == null) continue;
    scored.push({
      score,
      result: {
        section: entry.section,
        sectionLabel: settingsSectionLabel(entry.section),
        settingId: entry.id,
        label: entry.label,
      },
    });
  }

  for (const section of SETTINGS_SECTIONS) {
    if (!isSettingsSectionShown(section.id, surface)) continue;
    const score = matchScore(
      needle,
      section.label,
      `${section.description} ${section.keywords ?? ""}`,
    );
    if (score == null) continue;
    scored.push({
      score: score + 0.5,
      result: {
        section: section.id,
        sectionLabel: section.label,
        settingId: null,
        label: section.label,
      },
    });
  }

  return scored
    .sort(
      (a, b) =>
        a.score - b.score || a.result.label.localeCompare(b.result.label),
    )
    .slice(0, limit)
    .map((item) => item.result);
}

export const SETTINGS_SECTION_DEFAULT: SettingsSectionId = "general";

export function isSettingsSectionId(
  value: unknown,
): value is SettingsSectionId {
  return SETTINGS_SECTIONS.some((section) => section.id === value);
}

export function settingsSectionLabel(id: SettingsSectionId): string {
  return (
    SETTINGS_SECTIONS.find((section) => section.id === id)?.label ?? "General"
  );
}

export function settingsSectionDescription(id: SettingsSectionId): string {
  return (
    SETTINGS_SECTIONS.find((section) => section.id === id)?.description ?? ""
  );
}

/** The page Settings last showed, when it is shown on `surface`; else the default. */
export function loadSettingsSection(
  surface: SettingsSurface = settingsSurface(),
): SettingsSectionId {
  try {
    const raw = localStorage.getItem(SECTION_KEY);
    return isSettingsSectionId(raw) ? shownSettingsSection(raw, surface) : SETTINGS_SECTION_DEFAULT;
  } catch {
    return SETTINGS_SECTION_DEFAULT;
  }
}

export function saveSettingsSection(id: SettingsSectionId) {
  try {
    localStorage.setItem(SECTION_KEY, id);
  } catch {
    // private mode / quota
  }
}

const COMPOSER_RUNNER_KEY = "watchman.composerRunner";

const FOLLOW_UP_BEHAVIOR_KEY = "watchman.followUpBehavior";

const CACHE_EXPIRY_ACTION_KEY = "watchman.cacheExpiryAction";

const COMPOSER_EFFORT_VISIBLE_KEY = "watchman.composerEffortVisible";

const MODEL_CONTROLS_KEY = "watchman.modelControls";

const FILE_TAB_MODE_KEY = "watchman.fileTabMode";

const TAB_ANIMATIONS_ENABLED_KEY = "watchman.tabAnimationsEnabled";

const COLLAPSED_PROJECT_RAIL_MODE_KEY = "watchman.collapsedProjectRailMode";

export type FollowUpBehavior = "auto" | "steer" | "queue";

export const FOLLOW_UP_BEHAVIOR_DEFAULT: FollowUpBehavior = "auto";

export function loadFollowUpBehavior(): FollowUpBehavior {
  try {
    const raw = localStorage.getItem(FOLLOW_UP_BEHAVIOR_KEY);
    return raw === "auto" || raw === "queue" || raw === "steer"
      ? raw
      : FOLLOW_UP_BEHAVIOR_DEFAULT;
  } catch {
    return FOLLOW_UP_BEHAVIOR_DEFAULT;
  }
}

export function saveFollowUpBehavior(value: FollowUpBehavior) {
  try {
    localStorage.setItem(FOLLOW_UP_BEHAVIOR_KEY, value);
  } catch {
    // private mode / quota
  }
}

/**
 * What an idle session does just before its prompt cache expires
 * (`cacheGuard.ts` expiryAction, run by App.tsx's cache-guard timer): save a
 * handoff to memory and clear the context, compact it, or nothing (the owner,
 * 2026-10-24: handoff and clear by default).
 */
export type CacheExpiryAction = "handoff" | "compact" | "off";

export const CACHE_EXPIRY_ACTION_DEFAULT: CacheExpiryAction = "handoff";

export function loadCacheExpiryAction(): CacheExpiryAction {
  try {
    const raw = localStorage.getItem(CACHE_EXPIRY_ACTION_KEY);
    return raw === "handoff" || raw === "compact" || raw === "off"
      ? raw
      : CACHE_EXPIRY_ACTION_DEFAULT;
  } catch {
    return CACHE_EXPIRY_ACTION_DEFAULT;
  }
}

export function saveCacheExpiryAction(value: CacheExpiryAction) {
  try {
    localStorage.setItem(CACHE_EXPIRY_ACTION_KEY, value);
  } catch {
    // private mode / quota
  }
}

export type FileTabMode = "pane" | "workspace";

export const FILE_TAB_MODE_DEFAULT: FileTabMode = "pane";

/** Choose whether an ordinary file joins the active pane or gets a top tab. */
export function loadFileTabMode(): FileTabMode {
  try {
    const raw = localStorage.getItem(FILE_TAB_MODE_KEY);
    return raw === "pane" || raw === "workspace" ? raw : FILE_TAB_MODE_DEFAULT;
  } catch {
    return FILE_TAB_MODE_DEFAULT;
  }
}

export function saveFileTabMode(value: FileTabMode) {
  try {
    localStorage.setItem(FILE_TAB_MODE_KEY, value);
  } catch {
    // private mode / quota
  }
}

export const TAB_ANIMATIONS_ENABLED_DEFAULT = true;

export function loadTabAnimationsEnabled(): boolean {
  return readFlag(TAB_ANIMATIONS_ENABLED_KEY) ?? TAB_ANIMATIONS_ENABLED_DEFAULT;
}

export function saveTabAnimationsEnabled(value: boolean) {
  writeFlag(TAB_ANIMATIONS_ENABLED_KEY, value);
}

export type CollapsedProjectRailMode = "compact" | "hidden";

export const COLLAPSED_PROJECT_RAIL_MODE_DEFAULT: CollapsedProjectRailMode =
  "compact";

export const COLLAPSED_PROJECT_RAIL_MODE_CHANGE_EVENT =
  "watchman:collapsed-project-rail-mode-change";

export function loadCollapsedProjectRailMode(): CollapsedProjectRailMode {
  try {
    const raw = localStorage.getItem(COLLAPSED_PROJECT_RAIL_MODE_KEY);
    return raw === "compact" || raw === "hidden"
      ? raw
      : COLLAPSED_PROJECT_RAIL_MODE_DEFAULT;
  } catch {
    return COLLAPSED_PROJECT_RAIL_MODE_DEFAULT;
  }
}

export function saveCollapsedProjectRailMode(value: CollapsedProjectRailMode) {
  try {
    localStorage.setItem(COLLAPSED_PROJECT_RAIL_MODE_KEY, value);
  } catch {
    // private mode / quota
  }
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<CollapsedProjectRailMode>(
      COLLAPSED_PROJECT_RAIL_MODE_CHANGE_EVENT,
      { detail: value },
    ),
  );
}

export function subscribeCollapsedProjectRailMode(onStoreChange: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(
    COLLAPSED_PROJECT_RAIL_MODE_CHANGE_EVENT,
    onStoreChange,
  );
  return () =>
    window.removeEventListener(
      COLLAPSED_PROJECT_RAIL_MODE_CHANGE_EVENT,
      onStoreChange,
    );
}

export type ModelControls = "menu" | "beside";

export const MODEL_CONTROLS_DEFAULT: ModelControls = "menu";

/** Fired on `window` when the composer model controls setting flips. */
export const MODEL_CONTROLS_CHANGE_EVENT = "watchman:model-controls-change";

export function loadModelControls(): ModelControls {
  try {
    const raw = localStorage.getItem(MODEL_CONTROLS_KEY);
    if (raw === "menu" || raw === "beside") return raw;
    if (raw == null) {
      // Migrate the previous effort-control toggle: on means beside the picker.
      const legacy = localStorage.getItem(COMPOSER_EFFORT_VISIBLE_KEY);
      if (legacy === "1" || legacy === "true") return "beside";
    }
  } catch {
    // private mode / quota
  }
  return MODEL_CONTROLS_DEFAULT;
}

export function saveModelControls(value: ModelControls) {
  try {
    localStorage.setItem(MODEL_CONTROLS_KEY, value);
  } catch {
    // private mode / quota
  }
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<ModelControls>(MODEL_CONTROLS_CHANGE_EVENT, {
      detail: value,
    }),
  );
}

export function subscribeModelControls(onStoreChange: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(MODEL_CONTROLS_CHANGE_EVENT, onStoreChange);
  return () =>
    window.removeEventListener(MODEL_CONTROLS_CHANGE_EVENT, onStoreChange);
}

export const COMPOSER_RUNNER_DEFAULT = true;

/** Fired on `window` when the composer mascot setting flips. */
export const COMPOSER_RUNNER_CHANGE_EVENT = "watchman:composer-runner-change";

export function loadComposerRunner(): boolean {
  return readFlag(COMPOSER_RUNNER_KEY) ?? COMPOSER_RUNNER_DEFAULT;
}

export function saveComposerRunner(value: boolean) {
  writeFlag(COMPOSER_RUNNER_KEY, value);
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<boolean>(COMPOSER_RUNNER_CHANGE_EVENT, { detail: value }),
  );
}

/**
 * The pet on the bar Watchman minimizes to (`minibar/ui/BarPet.tsx`), shown or
 * hidden on its own, apart from the composer's mascot (the owner, 2026-10-29:
 * "add a setting in Appearance to show/hide it in the minibar").
 */
const MINIBAR_PET_KEY = "watchman.minibarPet";
export const MINIBAR_PET_DEFAULT = true;
/** Fired on `window` when the bar's pet is shown or hidden. */
export const MINIBAR_PET_CHANGE_EVENT = "watchman:minibar-pet-change";

export function loadMinibarPet(): boolean {
  return readFlag(MINIBAR_PET_KEY) ?? MINIBAR_PET_DEFAULT;
}

export function saveMinibarPet(value: boolean) {
  writeFlag(MINIBAR_PET_KEY, value);
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<boolean>(MINIBAR_PET_CHANGE_EVENT, { detail: value }));
}

/**
 * The minimized bar's own buttons, each shown or hidden in Settings ›
 * Appearance (the owner, 2026-10-29): its drag grip (`ui/MiniBar.tsx`; hidden,
 * the bar stays where it is) and its button that shows or hides the pet.
 * Fired with `MINIBAR_PET_CHANGE_EVENT`, which the bar already listens for.
 */
export type MinibarButton = "grip" | "petToggle";
const MINIBAR_BUTTON_KEYS: Record<MinibarButton, string> = {
  grip: "watchman.minibarGrip",
  petToggle: "watchman.minibarPetToggle",
};

export function loadMinibarButton(button: MinibarButton): boolean {
  return readFlag(MINIBAR_BUTTON_KEYS[button]) ?? true;
}

export function saveMinibarButton(button: MinibarButton, value: boolean) {
  writeFlag(MINIBAR_BUTTON_KEYS[button], value);
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<boolean>(MINIBAR_PET_CHANGE_EVENT, { detail: value }));
}

const CHAT_AGENT_TOOLS_KEY = "watchman.chatAgentTools";

/**
 * Chat replies use the CLI agent's own tools (Claude's web search and fetch,
 * Codex's web search, agy's own) instead of Watchman searching the web on
 * this machine and pasting what it found. Read per reply by
 * `chat/ui/ChatPage.tsx` through `chat/model/chatTools.ts` chatToolPlan.
 */
export const CHAT_AGENT_TOOLS_DEFAULT = true;

export function loadChatAgentTools(): boolean {
  return readFlag(CHAT_AGENT_TOOLS_KEY) ?? CHAT_AGENT_TOOLS_DEFAULT;
}

export function saveChatAgentTools(value: boolean) {
  writeFlag(CHAT_AGENT_TOOLS_KEY, value);
}

const NOTES_ENABLED_KEY = "watchman.notesEnabled";

export const NOTES_ENABLED_DEFAULT = true;

/** Fired on `window` when the Notes UI setting flips. */
export const NOTES_ENABLED_CHANGE_EVENT = "watchman:notes-enabled-change";

export function loadNotesEnabled(): boolean {
  return readFlag(NOTES_ENABLED_KEY) ?? NOTES_ENABLED_DEFAULT;
}

export function saveNotesEnabled(value: boolean) {
  writeFlag(NOTES_ENABLED_KEY, value);
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<boolean>(NOTES_ENABLED_CHANGE_EVENT, { detail: value }),
  );
}

export function subscribeNotesEnabled(onStoreChange: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(NOTES_ENABLED_CHANGE_EVENT, onStoreChange);
  return () =>
    window.removeEventListener(NOTES_ENABLED_CHANGE_EVENT, onStoreChange);
}

const QUICK_COMPOSER_ENABLED_KEY = "watchman.quickComposerEnabled";
const QUICK_COMPOSER_SHORTCUT_KEY = "watchman.quickComposerShortcut";

export const QUICK_COMPOSER_ENABLED_DEFAULT = true;

export function loadQuickComposerEnabled(): boolean {
  return readFlag(QUICK_COMPOSER_ENABLED_KEY) ?? QUICK_COMPOSER_ENABLED_DEFAULT;
}

export function saveQuickComposerEnabled(value: boolean) {
  writeFlag(QUICK_COMPOSER_ENABLED_KEY, value);
}

export function loadQuickComposerShortcut(): string {
  try {
    const value = localStorage.getItem(QUICK_COMPOSER_SHORTCUT_KEY);
    return value && isGlobalShortcut(value)
      ? value
      : QUICK_COMPOSER_DEFAULT_SHORTCUT;
  } catch {
    return QUICK_COMPOSER_DEFAULT_SHORTCUT;
  }
}

export function saveQuickComposerShortcut(value: string) {
  if (!isGlobalShortcut(value)) return;
  // Same conflict rules as every other row, so the separately stored Quick
  // Composer chord cannot claim a combination another command already owns.
  const shortcut = validateKeybindingShortcut(QUICK_COMPOSER_COMMAND, value);
  try {
    localStorage.setItem(QUICK_COMPOSER_SHORTCUT_KEY, shortcut);
  } catch {
    // private mode / quota
  }
}

const LIVE_AGENTS_ENABLED_KEY = "watchman.liveAgentsEnabled";

export const LIVE_AGENTS_ENABLED_DEFAULT = true;

/** Fired on `window` when the working-agents rail card setting flips. */
export const LIVE_AGENTS_ENABLED_CHANGE_EVENT =
  "watchman:live-agents-enabled-change";

export function loadLiveAgentsEnabled(): boolean {
  return readFlag(LIVE_AGENTS_ENABLED_KEY) ?? LIVE_AGENTS_ENABLED_DEFAULT;
}

export function saveLiveAgentsEnabled(value: boolean) {
  writeFlag(LIVE_AGENTS_ENABLED_KEY, value);
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<boolean>(LIVE_AGENTS_ENABLED_CHANGE_EVENT, {
      detail: value,
    }),
  );
}

export function subscribeLiveAgentsEnabled(onStoreChange: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(LIVE_AGENTS_ENABLED_CHANGE_EVENT, onStoreChange);
  return () =>
    window.removeEventListener(LIVE_AGENTS_ENABLED_CHANGE_EVENT, onStoreChange);
}

const AUTO_WORKTREE_KEY = "watchman.autoWorktree";

/**
 * A new agent in a Git project starts in a worktree of its own while another
 * agent is at work in the project folder (worktreeActivity.ts
 * `mainCheckoutInUse`), unless the user picks the current checkout.
 */
export const AUTO_WORKTREE_DEFAULT = true;

/** Fired on `window` when the automatic-worktree setting flips. */
export const AUTO_WORKTREE_CHANGE_EVENT = "watchman:auto-worktree-change";

export function loadAutoWorktree(): boolean {
  return readFlag(AUTO_WORKTREE_KEY) ?? AUTO_WORKTREE_DEFAULT;
}

export function saveAutoWorktree(value: boolean) {
  writeFlag(AUTO_WORKTREE_KEY, value);
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<boolean>(AUTO_WORKTREE_CHANGE_EVENT, { detail: value }),
  );
}

export function subscribeAutoWorktree(onStoreChange: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(AUTO_WORKTREE_CHANGE_EVENT, onStoreChange);
  return () =>
    window.removeEventListener(AUTO_WORKTREE_CHANGE_EVENT, onStoreChange);
}

const CLEAN_FINISHED_WORKTREES_KEY = "watchman.cleanFinishedWorktrees";

/** An agent's worktree goes once its work is merged, clean and no conversation is open in it. */
export const CLEAN_FINISHED_WORKTREES_DEFAULT = true;

/** Fired on `window` when the finished-worktree cleanup setting flips. */
export const CLEAN_FINISHED_WORKTREES_CHANGE_EVENT =
  "watchman:clean-finished-worktrees-change";

export function loadCleanFinishedWorktrees(): boolean {
  return (
    readFlag(CLEAN_FINISHED_WORKTREES_KEY) ?? CLEAN_FINISHED_WORKTREES_DEFAULT
  );
}

export function saveCleanFinishedWorktrees(value: boolean) {
  writeFlag(CLEAN_FINISHED_WORKTREES_KEY, value);
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<boolean>(CLEAN_FINISHED_WORKTREES_CHANGE_EVENT, {
      detail: value,
    }),
  );
}

export function subscribeCleanFinishedWorktrees(onStoreChange: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(CLEAN_FINISHED_WORKTREES_CHANGE_EVENT, onStoreChange);
  return () =>
    window.removeEventListener(
      CLEAN_FINISHED_WORKTREES_CHANGE_EVENT,
      onStoreChange,
    );
}

const CLOSE_TO_TRAY_KEY = "watchman.closeToTray";

export const CLOSE_TO_TRAY_DEFAULT = true;

export function loadCloseToTray(): boolean {
  // Close to tray is Windows-only: nowhere else installs a tray icon.
  if (!IS_WIN) return false;
  return readFlag(CLOSE_TO_TRAY_KEY) ?? CLOSE_TO_TRAY_DEFAULT;
}

export function saveCloseToTray(value: boolean) {
  writeFlag(CLOSE_TO_TRAY_KEY, value);
}

const RAIL_MENU_FOLDED_KEY = "watchman.railMenuFolded";

/** The rail's menu (Inbox to Chat) folded to one row of icons (app/shell/ProjectRail.tsx). */
export function loadRailMenuFolded(): boolean {
  return readFlag(RAIL_MENU_FOLDED_KEY) ?? false;
}

export function saveRailMenuFolded(value: boolean) {
  writeFlag(RAIL_MENU_FOLDED_KEY, value);
}

const GRID_ARCADE_ENABLED_KEY = "watchman.gridArcadeEnabled";

export const GRID_ARCADE_ENABLED_DEFAULT = true;

/** Fired on `window` when the empty-session games setting flips. */
export const GRID_ARCADE_ENABLED_CHANGE_EVENT =
  "watchman:grid-arcade-enabled-change";

export function loadGridArcadeEnabled(): boolean {
  return readFlag(GRID_ARCADE_ENABLED_KEY) ?? GRID_ARCADE_ENABLED_DEFAULT;
}

export function saveGridArcadeEnabled(value: boolean) {
  writeFlag(GRID_ARCADE_ENABLED_KEY, value);
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<boolean>(GRID_ARCADE_ENABLED_CHANGE_EVENT, {
      detail: value,
    }),
  );
}

export function subscribeGridArcadeEnabled(onStoreChange: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(GRID_ARCADE_ENABLED_CHANGE_EVENT, onStoreChange);
  return () =>
    window.removeEventListener(GRID_ARCADE_ENABLED_CHANGE_EVENT, onStoreChange);
}

const DIFF_VIEWER_KEY = "watchman.diffViewer";

export type DiffViewer = "editor" | "unified";

export const DIFF_VIEWER_DEFAULT: DiffViewer = "editor";

/** Fired on `window` when the working-tree diff layout flips. */
export const DIFF_VIEWER_CHANGE_EVENT = "watchman:diff-viewer-change";

function isDiffViewer(value: unknown): value is DiffViewer {
  return value === "editor" || value === "unified";
}

export function loadDiffViewer(): DiffViewer {
  try {
    const raw = localStorage.getItem(DIFF_VIEWER_KEY);
    return isDiffViewer(raw) ? raw : DIFF_VIEWER_DEFAULT;
  } catch {
    return DIFF_VIEWER_DEFAULT;
  }
}

export function saveDiffViewer(value: DiffViewer) {
  const next = isDiffViewer(value) ? value : DIFF_VIEWER_DEFAULT;
  try {
    localStorage.setItem(DIFF_VIEWER_KEY, next);
  } catch {
    // private mode / quota
  }
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<DiffViewer>(DIFF_VIEWER_CHANGE_EVENT, { detail: next }),
  );
}

export function subscribeDiffViewer(onStoreChange: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(DIFF_VIEWER_CHANGE_EVENT, onStoreChange);
  return () =>
    window.removeEventListener(DIFF_VIEWER_CHANGE_EVENT, onStoreChange);
}

const FORMAT_ON_SAVE_KEY = "watchman.formatOnSave";

export const FORMAT_ON_SAVE_DEFAULT = true;

export function loadFormatOnSave(): boolean {
  return readFlag(FORMAT_ON_SAVE_KEY) ?? FORMAT_ON_SAVE_DEFAULT;
}

export function saveFormatOnSave(value: boolean) {
  writeFlag(FORMAT_ON_SAVE_KEY, value);
}

const AUTOSAVE_KEY = "watchman.autosave";
const AUTOSAVE_CHANGE_EVENT = "watchman:autosave-change";

export const AUTOSAVE_DEFAULT = true;

export function loadAutosave(): boolean {
  return readFlag(AUTOSAVE_KEY) ?? AUTOSAVE_DEFAULT;
}

export function saveAutosave(value: boolean): boolean {
  writeFlag(AUTOSAVE_KEY, value);
  const saved = loadAutosave();
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(AUTOSAVE_CHANGE_EVENT));
  }
  return saved;
}

export function subscribeAutosave(onStoreChange: () => void) {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key === AUTOSAVE_KEY) onStoreChange();
  };
  window.addEventListener(AUTOSAVE_CHANGE_EVENT, onStoreChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(AUTOSAVE_CHANGE_EVENT, onStoreChange);
    window.removeEventListener("storage", onStorage);
  };
}

const CLAUDE_HOOKS_KEY = "watchman.claudeHooks";

export const CLAUDE_HOOKS_DEFAULT = true;

export function loadClaudeHooks(): boolean {
  return readFlag(CLAUDE_HOOKS_KEY) ?? CLAUDE_HOOKS_DEFAULT;
}

export function saveClaudeHooks(value: boolean) {
  writeFlag(CLAUDE_HOOKS_KEY, value);
}

const CTRL = IS_MAC ? "⌃" : "Ctrl+";

/** Moves the current project one place up / down its rail section (`projectRailMove.ts`). */
export const PROJECT_MOVE_UP_COMMAND = "Project: Move Up";
export const PROJECT_MOVE_DOWN_COMMAND = "Project: Move Down";

export type KeybindingRow = {
  command: string;
  keys: string;
  when: string;
  /** Listed for reference only: no recorder in Settings, no stored override. */
  fixed?: true;
};

/**
 * Mirrors the bindings we actually handle: the native menu accelerators in
 * `src-tauri/src/menu.rs`, `tabCommand`, the window key handler in App, and
 * focused surface handlers such as the draft composer workspace toggle.
 */
export const KEYBINDINGS: KeybindingRow[] = [
  { command: "App: Settings", keys: `${MOD},`, when: "Always" },
  { command: "App: Search", keys: `${MOD}K`, when: "Always" },
  { command: "App: Go to File", keys: `${MOD}P`, when: "Always" },
  { command: "App: Command Palette", keys: `${MOD}${SHIFT}P`, when: "Always" },
  { command: "App: Find in Files", keys: `${MOD}${SHIFT}F`, when: "Always" },
  { command: "App: Open Project", keys: `${MOD}O`, when: "Always" },
  { command: "App: New Window", keys: `${MOD}${SHIFT}N`, when: "Always" },
  ...(IS_MAC
    ? [
        {
          command: "App: Quick Composer",
          keys: `${MOD}${SHIFT}Space`,
          when: "Anywhere",
        },
      ]
    : []),
  { command: "App: Toggle Sidebar", keys: `${MOD}B`, when: "Always" },
  {
    command: "App: Toggle Session Sidebar",
    keys: `${MOD}${SHIFT}B`,
    when: "Always",
  },
  { command: "App: Switch Model", keys: `${MOD}.`, when: "Always" },
  {
    command: "Composer: Toggle Workspace",
    keys: `${MOD}${SHIFT}G`,
    when: "Draft session composer",
  },
  // Handled by the composer's key handler (`followUpSend.ts` isAlternateSend):
  // while a turn runs, the message steers if Settings says queue, else queues.
  {
    command: "Composer: Send the Other Way",
    keys: `${MOD}Enter`,
    when: "composerFocus && sessionBusy",
  },
  { command: "View: Reload", keys: `${MOD}${SHIFT}R`, when: "Always" },
  { command: "View: Zoom In", keys: `${MOD}+`, when: "Always" },
  { command: "View: Zoom Out", keys: `${MOD}-`, when: "Always" },
  { command: "View: Reset Zoom", keys: `${MOD}0`, when: "Always" },
  { command: "Tab: New", keys: `${MOD}T`, when: "Always" },
  { command: "Tab: Close Others", keys: `${MOD}${ALT}T`, when: "Always" },
  { command: "Tab: Close All", keys: `${MOD}${SHIFT}W`, when: "Always" },
  { command: "Tab: Next", keys: `${MOD}${SHIFT}]`, when: "Always" },
  { command: "Tab: Previous", keys: `${MOD}${SHIFT}[`, when: "Always" },
  { command: "Tab: Cycle Next", keys: `${CTRL}Tab`, when: "Always" },
  {
    command: "Tab: Cycle Previous",
    keys: `${CTRL}${SHIFT}Tab`,
    when: "Always",
  },
  { command: "Tab: Back", keys: `${MOD}[`, when: "Always" },
  { command: "Tab: Forward", keys: `${MOD}]`, when: "Always" },
  { command: "Tab: Activate 1–8", keys: `${MOD}1 … ${MOD}8`, when: "Always" },
  { command: "Tab: Activate Last", keys: `${MOD}9`, when: "Always" },
  {
    command: "Session: Archive",
    keys: `${MOD}${SHIFT}A`,
    when: "sessionFocus && !overlay",
  },
  // Handled by the window Escape listener in `App.tsx`
  // (`shouldStopFocusedTurnOnEscape` in `workspace/model/tabKeys.ts`).
  {
    command: "Session: Stop",
    keys: "Esc",
    when: "sessionBusy && !terminalFocus",
    fixed: true,
  },
  {
    command: "Session: Previous",
    keys: `${MOD}${SHIFT}↑`,
    when: "!overlay && (!textFocus || emptyComposer)",
  },
  {
    command: "Session: Next",
    keys: `${MOD}${SHIFT}↓`,
    when: "!overlay && (!textFocus || emptyComposer)",
  },
  {
    command: "Session: Previous in Current Tab",
    keys: `${MOD}↑`,
    when: "!overlay && (!textFocus || emptyComposer)",
  },
  {
    command: "Session: Next in Current Tab",
    keys: `${MOD}↓`,
    when: "!overlay && (!textFocus || emptyComposer)",
  },
  {
    command: "Project: Previous",
    keys: `${MOD}${SHIFT}←`,
    when: "!overlay && (!textFocus || emptyComposer)",
  },
  {
    command: "Project: Next",
    keys: `${MOD}${SHIFT}→`,
    when: "!overlay && (!textFocus || emptyComposer)",
  },
  // `tabKeys.ts` move-project-up/down → `useListNavigation.ts` onMoveCurrentProject.
  {
    command: PROJECT_MOVE_UP_COMMAND,
    keys: `${MOD}${ALT}${SHIFT}↑`,
    when: "!overlay && (!textFocus || emptyComposer)",
  },
  {
    command: PROJECT_MOVE_DOWN_COMMAND,
    keys: `${MOD}${ALT}${SHIFT}↓`,
    when: "!overlay && (!textFocus || emptyComposer)",
  },
  { command: "Pane: Close", keys: `${MOD}W`, when: "Always" },
  { command: "Pane: Split Right", keys: `${MOD}D`, when: "!editorFocus" },
  {
    command: "Pane: Split Down",
    keys: `${MOD}${SHIFT}D`,
    when: "!editorFocus",
  },
  { command: "Pane: Focus Left", keys: `${MOD}${ALT}←`, when: "Always" },
  { command: "Pane: Focus Right", keys: `${MOD}${ALT}→`, when: "Always" },
  { command: "Pane: Focus Up", keys: `${MOD}${ALT}↑`, when: "Always" },
  { command: "Pane: Focus Down", keys: `${MOD}${ALT}↓`, when: "Always" },
  { command: "Terminal: New", keys: `${MOD}\``, when: "Always" },
  { command: "Terminal: New Tab", keys: `${MOD}${SHIFT}\``, when: "Always" },
  { command: "Terminal: Toggle Dock", keys: `${MOD}J`, when: "Always" },
  { command: "Editor: Find", keys: `${MOD}F`, when: "editorFocus" },
  { command: "Editor: Replace", keys: `${MOD}${ALT}F`, when: "editorFocus" },
];

const KEYBINDING_OVERRIDES_KEY = "watchman.keybindingOverrides";
const KEYBINDINGS_CHANGE_EVENT = "watchman:keybindings-change";

export type KeybindingOverride = {
  disabled?: boolean;
  shortcut?: string;
};

export type KeybindingOverrides = Record<string, KeybindingOverride>;

const VALID_COMMANDS = new Set(
  KEYBINDINGS.filter((row) => !row.fixed).map((row) => row.command),
);

const KEY_CODES: Record<string, string> = {
  " ": "Space",
  Enter: "Enter",
  Space: "Space",
  Tab: "Tab",
  "`": "Backquote",
  "[": "BracketLeft",
  "]": "BracketRight",
  ",": "Comma",
  ".": "Period",
  "+": "Equal",
  "-": "Minus",
  "\\": "Backslash",
  "↑": "ArrowUp",
  "↓": "ArrowDown",
  "←": "ArrowLeft",
  "→": "ArrowRight",
};

const DISPLAY_MODIFIERS: [string, string][] = IS_MAC
  ? [
      ["⌘", "Command"],
      ["⌃", "Control"],
      ["⌥", "Option"],
      ["⇧", "Shift"],
    ]
  : [
      ["Ctrl+", "Control"],
      ["Alt+", "Option"],
      ["Shift+", "Shift"],
    ];

const QUICK_COMPOSER_COMMAND = "App: Quick Composer";
const ACTIVATE_RANGE_COMMAND = "Tab: Activate 1–8";

/**
 * Every chord a command owns by default, in stored form. Grouped rows expand
 * to one chord per key so a rebind can never shadow a working shortcut.
 */
function defaultShortcutsFor(command: string): string[] {
  const row = KEYBINDINGS.find((entry) => entry.command === command);
  if (!row) return [];
  let rest = row.keys;
  const modifiers: string[] = [];
  for (const [display, modifier] of DISPLAY_MODIFIERS) {
    if (rest.startsWith(display)) {
      modifiers.push(modifier);
      rest = rest.slice(display.length);
    }
  }
  const chords = (code: string) => {
    const value = canonicalShortcut(
      modifiers.length ? [...modifiers, code].join("+") : code,
    );
    return value ? [value] : [];
  };
  if (row.keys.includes("…")) {
    return [1, 2, 3, 4, 5, 6, 7, 8].flatMap((digit) =>
      chords(`Digit${digit}`),
    );
  }
  if (/^[A-Za-z]$/.test(rest)) return chords(`Key${rest.toUpperCase()}`);
  if (/^[0-9]$/.test(rest)) return chords(`Digit${rest}`);
  if (KEY_CODES[rest]) return chords(KEY_CODES[rest]);
  if (/^F(?:[1-9]|1[0-9]|2[0-4])$/.test(rest)) return chords(rest);
  return [];
}

/** Chord to owning command, covering defaults, live overrides and Quick Composer. */
function shortcutOwners(): Map<string, string> {
  const owners = new Map<string, string>();
  for (const row of KEYBINDINGS) {
    // The Quick Composer chord is stored separately from the table.
    const chords =
      row.command === QUICK_COMPOSER_COMMAND
        ? [loadQuickComposerShortcut()]
        : defaultShortcutsFor(row.command);
    for (const chord of chords) owners.set(chord, row.command);
  }
  for (const [command, override] of Object.entries(
    loadKeybindingOverrides(),
  )) {
    if (override.shortcut) owners.set(override.shortcut, command);
  }
  return owners;
}

function validateShortcut(command: string, shortcut: string): string {
  const canonical = canonicalShortcut(shortcut);
  if (!canonical) throw new Error("That combination is not a valid shortcut");
  if (command === ACTIVATE_RANGE_COMMAND && !/Digit[1-8]$/.test(canonical)) {
    throw new Error("Tab: Activate 1–8 needs a number key from 1 to 8");
  }
  return canonical;
}

/** Shared by both save paths so no chord can be claimed twice. */
export function validateKeybindingShortcut(
  command: string,
  shortcut: string,
): string {
  const canonical = validateShortcut(command, shortcut);
  const owner = shortcutOwners().get(canonical);
  if (owner && owner !== command) {
    throw new Error(`Already used by ${owner}`);
  }
  return canonical;
}

let cacheStorage: Storage | null = null;
let cacheRaw: string | null = null;
let cacheValue: KeybindingOverrides = {};

function parseKeybindingOverrides(raw: string | null): KeybindingOverrides {
  const value = JSON.parse(raw ?? "{}");
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const next: KeybindingOverrides = {};
  for (const [command, entry] of Object.entries(
    value as Record<string, unknown>,
  )) {
    if (!VALID_COMMANDS.has(command) || !entry || typeof entry !== "object")
      continue;
    const override = entry as { disabled?: unknown; shortcut?: unknown };
    const disabled = override.disabled === true;
    const shortcut =
      typeof override.shortcut === "string"
        ? (canonicalShortcut(override.shortcut) ?? undefined)
        : undefined;
    if (shortcut) next[command] = { shortcut };
    else if (disabled) next[command] = { disabled: true };
  }
  return next;
}

/** Cached per raw value: this runs several times on every keydown. Returns a fresh object. */
export function loadKeybindingOverrides(): KeybindingOverrides {
  try {
    const storage = localStorage;
    const raw = storage.getItem(KEYBINDING_OVERRIDES_KEY);
    if (cacheStorage === storage && cacheRaw === raw) return { ...cacheValue };
    const next = parseKeybindingOverrides(raw);
    cacheStorage = storage;
    cacheRaw = raw;
    cacheValue = next;
    return { ...next };
  } catch {
    return {};
  }
}

export function saveKeybindingOverride(
  command: string,
  override: KeybindingOverride,
): KeybindingOverrides {
  const next = loadKeybindingOverrides();
  if (override.disabled) next[command] = { disabled: true };
  else if (override.shortcut) {
    const shortcut = validateKeybindingShortcut(command, override.shortcut);
    next[command] = { shortcut };
  } else delete next[command];
  try {
    if (Object.keys(next).length) {
      localStorage.setItem(KEYBINDING_OVERRIDES_KEY, JSON.stringify(next));
    } else {
      localStorage.removeItem(KEYBINDING_OVERRIDES_KEY);
    }
  } catch {
    throw new Error("Could not save shortcuts");
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(KEYBINDINGS_CHANGE_EVENT));
  }
  return next;
}

export type ShortcutEvent = Pick<KeyboardEvent, "code"> &
  Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "altKey" | "shiftKey">;

export function shortcutMatches(
  shortcut: string,
  event: ShortcutEvent,
): boolean {
  // Copy the fields: real keyboard events expose modifiers as prototype
  // accessors, so spreading the event would silently drop all of them.
  return (
    shortcutFromKeyEvent({
      code: event.code,
      metaKey: event.metaKey,
      ctrlKey: event.ctrlKey,
      altKey: event.altKey,
      shiftKey: event.shiftKey,
    }) === shortcut
  );
}

export function matchCustomKeybinding(event: ShortcutEvent): string | null {
  for (const [command, override] of Object.entries(loadKeybindingOverrides())) {
    if (override.shortcut && shortcutMatches(override.shortcut, event)) {
      return command;
    }
  }
  return null;
}

export function keybindingPressed(
  command: string,
  event: ShortcutEvent,
  defaultMatch: boolean,
): boolean {
  const override = loadKeybindingOverrides()[command];
  if (override?.disabled) return false;
  if (override?.shortcut) return shortcutMatches(override.shortcut, event);
  return defaultMatch;
}

export function keybindingShortcutLabel(
  command: string,
  fallback: string,
): string | null {
  const override = loadKeybindingOverrides()[command];
  if (override?.disabled) return null;
  return override?.shortcut
    ? quickComposerShortcutLabel(override.shortcut)
    : fallback;
}

export function keybindingShortcutTokens(
  command: string,
  fallback: string,
): string | null {
  const override = loadKeybindingOverrides()[command];
  if (override?.disabled) return null;
  return override?.shortcut
    ? shortcutTokens(override.shortcut)
    : fallback;
}

export function subscribeKeybindings(onStoreChange: () => void) {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key === KEYBINDING_OVERRIDES_KEY) onStoreChange();
  };
  window.addEventListener(KEYBINDINGS_CHANGE_EVENT, onStoreChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(KEYBINDINGS_CHANGE_EVENT, onStoreChange);
    window.removeEventListener("storage", onStorage);
  };
}

export function currentKeybindings(): KeybindingRow[] {
  const overrides = loadKeybindingOverrides();
  return KEYBINDINGS.map((row) => {
    if (row.command === "App: Quick Composer") {
      return {
        ...row,
        keys: loadQuickComposerEnabled()
          ? quickComposerShortcutLabel(loadQuickComposerShortcut())
          : "Disabled",
      };
    }
    const override = overrides[row.command];
    return {
      ...row,
      keys: override?.disabled
        ? "Disabled"
        : override?.shortcut
          ? quickComposerShortcutLabel(override.shortcut)
          : row.keys,
    };
  });
}

export function filterKeybindings(
  rows: KeybindingRow[],
  query: string,
): KeybindingRow[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return rows;
  return rows.filter(
    (row) =>
      row.command.toLowerCase().includes(needle) ||
      row.keys.toLowerCase().includes(needle) ||
      row.when.toLowerCase().includes(needle),
  );
}
