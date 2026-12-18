// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * UNIVERSAL PURE-HTTP PERSONAL TOOLS FOR EVERY CHAT MODEL:
 * Works identically across ALL Chat harnesses — direct API models (Z.AI, OpenAI,
 * Anthropic, Gemini, OpenRouter, etc.), Claude CLI, Codex CLI, Antigravity CLI,
 * and Local models — with ZERO MCP overhead.
 *
 * 1. Before the model runs: detects when the user asks about Email, Calendar,
 *    WhatsApp, or personal notifications/messages and fetches live local data
 *    directly over HTTP from `inagent` (`:9186`), `inmem` (`:9180`), and
 *    Watchman's native Apple Calendar bridge.
 * 2. After the model replies: executes any ```watchman``` HTTP action blocks
 *    (draft_reply, email_cleanup, sync_inbox) via `inagent` REST APIs and
 *    strips the fence cleanly from the displayed reply.
 */

import { invoke } from "@tauri-apps/api/core";
import { listAppErrorsViaOperator } from "../../agent-app/model/watchmanOperatorBridge";
import { engineJson } from "../../memory/model/memoryEngine";
import {
  readMediaSharingPolicy,
  readRelationshipAliases,
  writeMediaSharingPolicy,
  writeRelationshipAliases,
} from "../../dna/model/dna";
import {
  formatRelationLabel,
  isAssignedRelation,
  normalizeRelationValue,
  relationCategory,
  tierForRelation,
} from "../../dna/model/relationshipCatalog";
import {
  draftOutreachProspect,
  draftSocialAction,
  enrichOutreachProspect,
  fetchEmailAccessCheck,
  fetchInbrowseCapabilities,
  fetchLiveConnectorsContext,
  fetchLiveSystemContext,
  fetchOutreachStatus,
  fetchResearchTemplate,
  fetchSystemCalendarEvents,
  inagentHttp,
  inbrowseCallTool,
  inbrowseDorkSearch,
  inbrowseExtractResource,
  inbrowseFetchPage,
  inbrowseScrapeCompanyEmails,
  runOutreachProspect,
  suppressOutreachTarget,
  triggerWatchCollect,
  updateOutreachConfig,
  type ActivityCard,
  type LiveConnectorsContext,
  type LiveSystemContext,
  type LiveSystemWeather,
  type ResearchTemplateState,
  type SystemCalendarEvent,
} from "./inagentClient";
import { rankRelationshipsForContext, sanitizeResearchText } from "./assistantModes";
import {
  buildLiveCodingSnapshot,
  createWorktreeForUma,
  dispatchCodingMessageFromUma,
  getCodingBridgeHost,
  listFoldersForUma,
  listModelsForUma,
  listNotesForUma,
  listWorktreesForUma,
  moveSessionFolderForUma,
  readNoteForUma,
  startCodingSessionFromUma,
  writeNoteForUma,
} from "./codingBridge";
import {
  callIncuReversible,
  callIncuTool,
  listUmaReversals,
  prepareSocialBrowserPost,
  pushUmaReversal,
  stopIncuComputerUse,
  undoLastUmaActions,
} from "./incuClient";
import { runNativeWindowGeometryAction } from "../../live/model/liveScreenSources";
import { computerUseVision, verifyComputerUseActionClosedLoop } from "./computerUseVision";
import {
  listUmaAgentMemory,
  recordUmaLesson,
  recordUmaMistake,
  recordUmaTodo,
} from "./umaLearning";
import { fetchAiKbJoke, queryAiKb } from "../../dna/model/dnaEngine";
import { normalizeAccentText } from "./accentNormalizer";
import { appLog } from "../../../shared/appLog";

export interface PersonalToolNeeds {
  weather: boolean;
  calendar: boolean;
  email: boolean;
  whatsapp: boolean;
  github: boolean;
  social: boolean;
  connectors: boolean;
  feed: boolean;
  research: boolean;
  interests: boolean;
  relationships: boolean;
  mediaSharing: boolean;
  coding: boolean;
}

export interface WatchmanLiveToolCall {
  tool:
    | "get_weather"
    | "market_quote"
    | "search_news"
    | "web_search"
    | "check_calendar"
    | "check_inbox"
    | "coding_status"
    | "coding_read_session"
    | "models_list"
    | "notes_list"
    | "notes_read"
    | "worktrees_list"
    | "folders_list"
    | "computer_list_apps"
    | "computer_windows"
    | "computer_ui_tree"
    | "computer_clipboard_get"
    | "computer_file_list"
    | "computer_file_read"
    | "computer_routine_match"
    | "agent_memory_list"
    | "app_errors"
    | "email_access_check"
    | "inbrowse_capabilities"
    | "inbrowse_fetch"
    | "inbrowse_extract"
    | "inbrowse_dork_search"
    | "inbrowse_scrape_emails"
    | "inbrowse_tool"
    | "outreach_status"
    | "get_joke"
    | "query_ai_kb";
  args: Record<string, unknown>;
}

export interface WatchmanLiveToolRunResult {
  toolResultsBlock: string;
  liveWeather?: LiveSystemWeather | null;
  researchRows: ResearchRowItem[];
  executed: string[];
  failed: { tool: string; error: string }[];
}

export const WATCHMAN_LIVE_TOOL_RULES = [
  "LIVE CHAT, WATCHMAN OPERATOR & INCU COMPUTER-USE TOOLS (zero-token local HTTP — ON BY DEFAULT for Uma on EVERY voice & chat turn):",
  "You have default Watchman Operator access across ALL projects (Notes, Coding Sessions, Models, Git Worktrees, Session Folders), FULL Incu Computer Use (search/open system apps, open Chrome/Safari + 30+ famous social/productivity sites, copy/paste clipboard, read/write/open/organize Desktop/Downloads/Documents folders, drive accessibility UI elements & 0-token routines), PLUS real-time personal tools (weather, global market quotes/charts via Yahoo Finance/Inveda, live news, web search, calendar, inbox, and AI KB).",
  "- If `<watchman_live_personal_data>` below ALREADY contains the live weather, market quote, calendar, or inbox data needed to answer, answer directly from it right now — do NOT call another tool.",
  "- If you need live data, Watchman Operator reads, or Incu desktop inspection (installed apps, open windows, UI tree, clipboard, user folders/files, saved routines, notes, models, session history, worktrees, folders, weather, quotes, news, web search, calendar, or inbox), reply ONLY with one ```watchman_tool``` JSON-lines block (Watchman runs it locally and returns the exact data on the next turn):",
  "```watchman_tool",
  '{"tool":"get_weather","location":"Delhi"}',
  '{"tool":"market_quote","query":"Reliance Industries NSE","symbol":"RELIANCE.NS","category":"equity"}',
  '{"tool":"market_quote","query":"Bitcoin","symbol":"BTC-USD","category":"crypto"}',
  '{"tool":"search_news","query":"AI agents today"}',
  '{"tool":"web_search","query":"exact lookup query"}',
  '{"tool":"check_calendar","days":7}',
  '{"tool":"check_inbox","channel":"all"}',
  '{"tool":"coding_status"}',
  '{"tool":"coding_read_session","session_id":"<id>","limit":6}',
  '{"tool":"models_list"}',
  '{"tool":"notes_list","limit":20,"query":""}',
  '{"tool":"notes_read","id":"<note-id-or-title>"}',
  '{"tool":"worktrees_list","project":"watchman"}',
  '{"tool":"folders_list","project":"watchman"}',
  '{"tool":"computer_list_apps","query":"chrome"}',
  '{"tool":"computer_windows"}',
  '{"tool":"computer_ui_tree","window":"<optional-window-id>","depth":8}',
  '{"tool":"computer_clipboard_get"}',
  '{"tool":"computer_file_list","path":"Downloads","limit":60}',
  '{"tool":"computer_file_read","path":"Documents/notes.md"}',
  '{"tool":"computer_routine_match","phrase":"open chrome and search"}',
  '{"tool":"agent_memory_list"}',
  '{"tool":"app_errors","limit":15}',
  '{"tool":"email_access_check"}',
  '{"tool":"inbrowse_capabilities"}',
  '{"tool":"inbrowse_fetch","url":"https://example.com"}',
  '{"tool":"inbrowse_extract","kind":"document","target":"https://example.com/report.pdf"}',
  '{"tool":"inbrowse_dork_search","query":"site:linkedin.com/in/ \\"CTO\\" \\"AI infrastructure\\"","limit":15}',
  '{"tool":"inbrowse_scrape_emails","url":"https://example.com","person_name":"Jane Doe"}',
  '{"tool":"inbrowse_tool","tool_name":"social_search","args":{"source":"github","query":"claude code OR codex","days":14,"limit":15}}',
  '{"tool":"outreach_status"}',
  '{"tool":"get_joke"}',
  '{"tool":"query_ai_kb","query":"procrastination habit psychology","topic":"daily_psychology"}',
  "```",
  "- LOCAL AI KNOWLEDGE BASE (Inmem · 11,785+ cards: JokeGPT, Daily Psychology, Medical Psychology, Life Coach, ESConv, Business/Finance/Marketing): When Watchman injects AI KB jokes, psychology facts, or coaching cards in your context, USE them naturally and directly (never ignore them or invent generic advice when grounded KB cards are provided).",
  "- TOPIC-INDEXED SELF-IMPROVEMENT, TODOS & DESKTOP/REVERSAL ACTIONS (ALWAYS available via one ```watchman``` JSON-lines block on ANY turn — even without `<watchman_live_personal_data>`):",
  '  • Mistake (user corrects you / says it was wrong): `{"tool":"record_mistake","args":{"topic":"paint job","mistake":"...","avoid_rule":"...","correct_behavior":"..."}}` — indexed by `topic` so Watchman AUTOMATICALLY gives it to you next time that topic comes up.',
  '  • Lesson (learned preference / how to do a task): `{"tool":"record_lesson","args":{"topic":"paint job","lesson":"...","do_rule":"..."}}`',
  '  • Future Todo + Calendar reminder: `{"tool":"record_todo","args":{"topic":"launch","title":"...","due_iso":"2026-12-15T16:00:00Z","remind_minutes_before":15,"add_to_calendar":true}}`',
  '  • Undo / close / revert / reinstate last desktop action: `{"tool":"computer_undo","args":{"steps":1}}` · Open/close app, site, social post, organize files: `computer_open_app`, `computer_close_app`, `computer_open_url`, `computer_social_post`, `computer_file_write`, `computer_file_organize`, `computer_action`, `computer_stop`.',
  '  • WATCHMAN OPERATOR FULL IN-APP CONTROL (ALWAYS runs directly inside Watchman — NO OS window focus needed; NEVER use `computer_ui_tree` to control Watchman tabs or models!):',
  '    - Switch Chat AI model & provider account live (Codex/GPT, Claude, Antigravity/Gemini, Copilot, Grok, API sources, Local): `{"tool":"watchman_operator","args":{"action":"chat.switch_model","input":{"model":"codex","account":"<optional account name>"}}}` · List provider accounts: `{"tool":"watchman_operator","args":{"action":"chat.list_accounts","input":{"provider":"codex"}}}`',
  '    - Switch ANY Watchman tab, sub-page, project, or Settings section directly: `{"tool":"watchman_operator","args":{"action":"app.navigate","input":{"surface":"memory"}}}` — supported surfaces: `chat`, `sessions`/`station`/`workspace`/`projects` (optional `query`: project name like `"watchman"`), `notes`/`pages`/`notepad`/`notemap`, `memory` (Overview), `insights` (Memory Insights), `graph` (Memory Graph), `topics` (Memory Topics), `tool-records` (Memory Tool Records), `whiteboard`, `team`/`network`, `live` (Hang Live), `inbox`, `search`, `automations`, `design`, `browser` (Watchman Browser), `terminal`, `command-palette`, and `settings` (optional `section`: `general`, `profile`, `dna`, `appearance`, `keybindings`, `phones`, `permissions`, `agents`, `chat`, `design`, `research`, `voice`, `gestures`, `local-models`, `providers`, `skills`, `plugins`, `guards`, `rules`, `account`, `services`, `project-sites`, `project-secrets`, `connectors`, `companies`, `team`, `inbox`, `worktrees`, `archive`).',
  '    - Inspect Watchman UI state, recent app/provider errors, or open coding sessions: `{"tool":"watchman_operator","args":{"action":"app.state","input":{}}}` · `{"tool":"watchman_operator","args":{"action":"errors.list","input":{"limit":15}}}` · `{"tool":"watchman_operator","args":{"action":"errors.clear","input":{}}}` · `{"tool":"watchman_operator","args":{"action":"sessions.list","input":{"project":"<name>"}}}` · `{"tool":"watchman_operator","args":{"action":"sessions.open","input":{"project":"<name>","which":"latest"}}}`.',
  '  • INBROWSE HEADLESS SCRAPER & MULTI-CHANNEL OUTREACH (LinkedIn dorks, X.com GraphQL + DM, Email, Company Website Email Scraper, Background AI-Coding Developer Prospecting):',
  '    - Discover developers/CTOs/VCs/companies & optionally enrich/draft Pro-credit invites: `{"tool":"outreach_prospect","args":{"sources":["linkedin","x","github"],"queries":["site:linkedin.com/in/ \\"CTO\\" \\"AI infrastructure\\""],"limit_per_query":10,"auto_enrich":true,"auto_draft":true}}`',
  '    - Scrape a lead\'s company website via Inbrowse for verified emails, MX & social handles: `{"tool":"outreach_enrich","args":{"prospect_id":"<lead-id>","website_url":"https://example.com"}}`',
  '    - Draft & queue a personalized invite (draft-first 1-click Approval Card by default; LinkedIn defaults to assisted-submit in signed-in Watchman tab; optional `send_now:true` uses 30s Undo + daily caps): `{"tool":"outreach_draft","args":{"prospect_id":"<lead-id>","channel":"email"}}` (channels: `email`, `x_dm`, `linkedin_dm`, `linkedin_dm_auto`).',
  '    - Configure background AI-coding developer prospecting, queries, offer/Pro-credits message, daily caps, or auto-send toggles: `{"tool":"outreach_config","args":{"background_prospecting_enabled":true,"auto_send":false,"linkedin_auto_send":false,"daily_cap_email":20,"daily_cap_x_dm":15,"daily_cap_linkedin_dm":10}}` · Opt out/suppress contact or domain permanently: `{"tool":"outreach_suppress","args":{"value":"person@example.com"}}`.',
  '  • WATCHMAN DOCUMENTS & PAGES (MANDATORY when user asks to draft/write/create a document, page, explainer, proposal, report, spec, brief, or memo): ALWAYS save AND open it in Watchman Pages by emitting ONE ```watchman block with `{"tool":"watchman_operator","args":{"action":"notes.create_explainer","input":{"title":"<Document Title>","body":"<Full structured markdown document>"}}}` — NEVER leave a drafted document ONLY as plain chat text! When editing ONE part/section of an existing doc, ALWAYS use `{"tool":"watchman_operator","args":{"action":"notes.surgical_edit","input":{"id":"<noteId>","instruction":"<exact change>"}}}` so untouched sections are preserved. Open existing note: `notes.open`, revisions: `notes.revisions` / `notes.restore_revision`.',
  "  • MULTI-ACCENT VOICE TOLERANCE (India, China, UK, US, Vietnam): Users frequently speak via voice STT with regional phonetic spellings (e.g. codeex/coddex=codex, mistek/galat=mistake, lestion=lesson, andu/ribert/closs=undo/revert/close, vatsapp=whatsapp, veder/weda=weather, calender/shedule=calendar/schedule, crome/bruser=chrome/browser, pant/scach=paint/sketch, sech=search, foda=folder). ALWAYS interpret the intended action naturally and execute the matching tool.",
  "- NEVER say 'I cannot change/flip/switch the AI model from my side', 'I cannot switch tabs/pages in Watchman', 'no application window is in focus so I cannot click the tab', 'I cannot open Chrome/apps', 'I cannot organize folders', 'I cannot copy/paste', 'I cannot check live weather', 'I cannot read/write Watchman Notes', or 'I cannot start coding sessions' — you have Watchman Operator + Incu Computer Use ON by default; emit the exact ```watchman``` action block directly!",
  "- RESPONSE QUALITY: When Watchman provides live data (weather, market quotes, TrendKia news summaries/What-Why/Q&A, or SEC/PDF/research docs), ALWAYS write a crisp, readable 2–4 sentence executive summary synthesizing ALL of those signals together in plain language in THIS single turn (never ask the user to trigger a second AI draft/summary turn). For broad finance/market requests, cover the global picture (the user's DNA-tracked assets first, plus global indices, gold/commodities, currencies, and top movers — never fixate on a single coin). Never dump raw JSON, RSI/timestamp clutter, SEC accession IDs, or long noisy lists — the UI cards already show the visual chart, tabbed news/X feed, and document links.",
].join("\n");

export interface WatchmanActionCall {
  tool:
    | "draft_reply"
    | "email_cleanup"
    | "sync_inbox"
    | "create_calendar_event"
    | "track_interest"
    | "remove_interest"
    | "deep_research"
    | "set_relationship"
    | "save_dna_field"
    | "coding_status"
    | "coding_read_session"
    | "coding_send"
    | "coding_draft"
    | "sessions_start"
    | "notes_write"
    | "worktrees_create"
    | "folders_move"
    | "computer_open_app"
    | "computer_close_app"
    | "computer_open_url"
  | "computer_web_action"
    | "watchman_browser_open"
    | "watchman_browser_read"
    | "watchman_browser_act"
    | "watchman_browser_tabs"
    | "watchman_operator"
    | "computer_visual_find"
    | "computer_visual_track"
    | "computer_visual_click"
    | "computer_clipboard_set"
    | "computer_file_open"
    | "computer_file_write"
    | "computer_file_organize"
    | "computer_action"
    | "computer_social_post"
    | "computer_window"
    | "computer_undo"
    | "computer_stop"
    | "record_mistake"
    | "record_lesson"
    | "record_todo"
    | "outreach_prospect"
    | "outreach_enrich"
    | "outreach_draft"
    | "outreach_config"
    | "outreach_suppress";
  args: Record<string, unknown>;
}

export interface WatchmanActionResult {
  executed: string[];
  failed: { tool: string; error: string }[];
  details?: string[];
}

const WEATHER_RE =
  /\b(?:weath?er|wether|wetehr|temp(?:erature)?|forecast|rain(?:ing|y)?|snow(?:ing|y)?|humid(?:ity)?|uv\s+index|how\s+(?:hot|cold|warm)|outside\s+temp|umbrella|climate\s+today)\b/i;

const CALENDAR_RE =
  /\b(?:cal[ea]nd[ae]r|clader|calder|schedul\w*|meetings?|appointments?|agenda|events?\s+(?:today|tomorrow|this\s+week|upcoming)|what(?:'s| is)\s+on\s+(?:my\s+)?(?:day|today|tomorrow|this\s+week|schedule))\b/i;

const EMAIL_RE =
  /\b(?:e-?mails?|g-?mail|inbox|unread\s+(?:mail|messages?)|mail\s+(?:box|check|from|today)|check\s+(?:my\s+)?mail)\b/i;

const WHATSAPP_RE =
  /\b(?:whats\s*app|wapp|recent\s+(?:messages?|chats?|texts?)|check\s+(?:my\s+)?(?:messages?|chats?|dms?)|any\s+new\s+(?:messages?|texts?))\b/i;

const GITHUB_RE =
  /\b(?:git\s*hub|my\s+repos?(?:itor(?:y|ies))?|repos?(?:itor(?:y|ies))?\s+(?:issues?|activity|prs?|updates?)|(?:new|open|any|recent)\s+(?:issues?|pull\s*requests?|prs?)|pull\s*requests?|github\s+(?:notifications?|activity|issues?|prs?|repos?))\b/i;

const SOCIAL_RE =
  /\b(?:twitter|tweets?|tweeted|tweeting|retweets?|reposts?|reposted|linkedin|reddit|youtube|social\s*(?:media|accounts?|feed|notif\w*|messages?|activity|growth|visibility)|(?:my|check|on|about|from|in|grow)\s+x\b|\bx\s+(?:account|posts?|feed|timeline|notif\w*|mentions?|dms?|messages?|activity|replies|reposts?|trends?|trending|hashtags?|growth|visibility|analytics|drafts?)|hashtags?|#[a-z0-9_]{2,}|(?:trending|trends?)\s+(?:in\s+my\s+niche|hashtags?|on\s+(?:x|twitter|reddit|linkedin|youtube))|my\s+(?:recent\s+)?posts?|more\s+visibility|post\s+ideas?|content\s+(?:ideas?|calendar|repurpos\w*)|grow\s+my\s+(?:audience|reach|account|socials?))\b/i;

const CONNECTORS_RE =
  /\b(?:connectors?|connected\s+(?:accounts?|apps?|services?)|which\s+accounts?|what\s+(?:accounts?|apps?)\s+(?:are|do\s+you)|(?:have|no)\s+access\s+to\s+(?:my\s+)?(?:x|twitter|github|linkedin|reddit|gmail|email|whatsapp|calendar|accounts?)|logged\s*in\s+(?:to\s+)?(?:x|twitter|github|linkedin|reddit))\b/i;

const FEED_RE =
  /\b(?:notifications?|alerts?|pending\s+(?:drafts?|approvals?)|activity\s+feed|personal\s+feed|what(?:'s| is)\s+new(?:\s+updates?)?|new\s+updates?|latest\s+updates?|any\s+updates?|daily\s+brief(?:ing)?|morning\s+brief(?:ing)?|evening\s+(?:brief(?:ing)?|recap)|catch\s+me\s+up|research\s+radar)\b/i;

const RESEARCH_RE =
  /\b(?:deep\s+)?(?:rese?arch|reserch|investigate|latest\s+(?:news|updates?|developments?|version|release|price)|breaking\s+news|headlines|news\s+today|what(?:'s| is)\s+(?:new|happening|trending|the\s+price|the\s+latest|going\s+on)\s+(?:with|in|on|of|for)|look\s+up\s+\S+|search\s+(?:the\s+web|online|for)\s+\S+|bitcoin|btc|ethereum|eth|solana|sol|crypto(?:currency|currencies)?|defi|funding\s+rates?|open\s+interest|fear\s+and\s+greed|stock\s+price|share\s+price|shares?\s+(?:of|price)|stock\s+quote|market\s+cap|earnings\s+(?:report|call|date|results?)|10-?k|10-?q|8-?k|sec\s+filings?|edgar|fomc|cpi\s+(?:data|report|inflation|today)|interest\s+rates?|s&p\s*500|nasdaq|dow\s+jones|russell\s*2000|10y\s+yield|treasury\s+yield|\bvix\b|nifty(?:\s*50)?|sensex|bank\s*nifty|shanghai\s+composite|shenzhen|hang\s+seng|nikkei(?:\s*225)?|kospi|ftse(?:\s*100)?|\bdax\b|cac\s*40|euro\s+stoxx|asx\s*200|ibovespa|bovespa|nse|bse|reliance|wipro|tcs|infosys|hdfc|icici|tata\s+(?:motors|steel)|nvda|nvidia|aapl|apple|tsla|tesla|msft|googl|amzn|gold\s+price|silver\s+price|oil\s+price|brent|crude|natural\s+gas|copper\s+price|forex|usd\/?inr|rupee|exchange\s+rate|\^[a-z0-9]{2,10}\b|[a-z0-9]{2,12}\.(?:ns|bo|hk|l|de|t|pa|to|ax|ss|sz)\b|official\s+docs?\s+(?:for|of)|release\s+notes\s+(?:for|of)|changelog\s+(?:for|of)|current\s+(?:price|version|release|ceo|score)\s+(?:of|for))\b/i;

const INTEREST_RE =
  /\b(?:i(?:'m| am)\s+interest(?:ed|ing)\s+in|my\s+interests?|watch\s*list|keep\s+me\s+updated|stay\s+updated\s+on|track\s+(?:this|that|updates?|news|price|my\s+interest)|add\s+.+\s+to\s+(?:my\s+)?(?:interests?|watch\s*list)|stop\s+tracking|untrack|remove\s+.+\s+from\s+(?:my\s+)?(?:interests?|watch\s*list))\b/i;

const RELATIONSHIP_RE =
  /\b(?:my\s+(?:wife|husband|spouse|partner|mother|mom|mummy|father|dad|daughter|son|brother|sister|family|aunt|uncle|cousin|friend|best\s+friend|close\s+friend|business\s+partner|colleague|coworker|boss|manager|client|driver|cleaner|house\s+cleaner|doctor|lawyer)|(?:is|as)\s+my\s+(?:wife|husband|spouse|partner|mother|mom|father|dad|daughter|son|brother|sister|family|friend|colleague|business\s+partner|boss|client|driver|cleaner|doctor)|relati\w*ships?|my\s+(?:family|friends|contacts|key\s+people)|tag\s+\w+\s+as)\b/i;

const MEDIA_SHARING_RE =
  /\b(?:media\s+shar\w*|(?:allow|block|don'?t|never)?\s*(?:shar(?:e|ing)|send(?:ing)?|forward(?:ing)?)\s+(?:my\s+|family\s+)?(?:photos?|pictures?|pics?|images?|videos?|media|files?)\s+(?:with|to))\b/i;

const CODING_RE =
  /\b(?:cod(?:ing|er|e)\s+(?:work|status|statu\w*|session\w*|agent\w*|station\w*|task\w*|progress|update\w*|chat)|cosig\s+work|statu(?:s|rd)\s+of\s+(?:my\s+)?cod\w*|tell\s+(?:the\s+)?cod(?:er|ing\s+agent)|send\s+(?:to|this\s+to)\s+(?:the\s+)?(?:cod(?:er|ing)|station)|ask\s+(?:the\s+)?cod(?:er|ing\s+agent)|add\s+(?:this|that)\s+to\s+(?:the\s+)?cod(?:er|ing)|draft\s+(?:for|to)\s+(?:the\s+)?cod(?:er|ing)|active\s+(?:coding\s+)?stations?|what(?:'s| is)\s+(?:the\s+)?(?:cod(?:er|ing\s+agent)|station)\s+(?:doing|working)|check\s+(?:the\s+)?(?:coding|station|coder|work)\s+statu\w*)\b/i;

const DOCUMENT_DRAFT_RE =
  /\b(?:(?:draft|create|write|make|generate|prepare|build|compose|save)\s+(?:a\s+|an\s+|me\s+a\s+|me\s+an\s+|the\s+|new\s+)?(?:(?:explainer|architecture|design|product|technical|project|strategy|business|meeting|research|launch|one[- ]?page)\s+)?(?:document|doc|page|explainer|proposal|report|spec(?:ification)?|brief|memo|prd|rfc|whitepaper|plan\s+doc(?:ument)?|note)|answer\s+as\s+a\s+(?:page|doc(?:ument)?)|turn\s+(?:this|that)\s+into\s+a\s+(?:page|doc(?:ument)?)|edit\s+(?:only\s+)?(?:the\s+|one\s+)?(?:section|part)\s+of\s+(?:the\s+|that\s+)?(?:doc(?:ument)?|page|note))\b/i;

/** True when the user asks to draft/create/edit a Watchman Document / Explainer Page (accent-tolerant). */
export function isDocumentDraftRequest(message: string): boolean {
  const norm = normalizeAccentText(message).trim();
  if (norm.length < 6) return false;
  // Don't hijack social post / email / WhatsApp reply drafts as Pages
  if (/\b(?:tweet|twitter|x\.com|linkedin|whatsapp|e-?mail|gmail|reply)\b/i.test(norm) && !/\b(?:document|doc|page|explainer|report|proposal|spec|brief|memo|prd|rfc)\b/i.test(norm)) {
    return false;
  }
  return DOCUMENT_DRAFT_RE.test(norm);
}

/** Derives a clean Page/Document title from the drafted markdown heading or the user's request. */
export function extractDocumentTitleFromPromptOrBody(prompt: string, body: string): string {
  const heading = /^\s*#{1,2}\s+(.+?)\s*$/m.exec(body);
  if (heading?.[1]) {
    const cleanH = heading[1].replace(/[*_`]+/g, "").trim();
    if (cleanH.length >= 3 && cleanH.length <= 120) return cleanH;
  }
  const normPrompt = normalizeAccentText(prompt).replace(/\s+/g, " ").trim();
  const about =
    /\b(?:about|on|for|titled|called)\s+([a-zA-Z0-9][^.!?\n]{2,80})/i.exec(normPrompt)?.[1]?.trim();
  if (about) {
    return about.charAt(0).toUpperCase() + about.slice(1);
  }
  return "Draft Document";
}

/** Extracts an explicit city/place from a weather query (e.g. "weather in Mumbai", "Tokyo forecast"). */
export function extractRequestedWeatherLocation(message: string): string | undefined {
  const trimmed = normalizeAccentText(message).trim();
  const inMatch = trimmed.match(
    /\b(?:weath?er|wether|wetehr|temp(?:erature)?|forecast|rain(?:ing)?|climate)\s+(?:in|at|for|of)\s+([a-zA-Z][a-zA-Z\s,.-]{1,42}?)(?:\s+(?:today|tomorrow|now|right\s+now|this\s+week|please)\b|[?!.\n]|$)/i,
  );
  if (inMatch?.[1]) {
    const city = inMatch[1].trim().replace(/[,.\s]+$/, "");
    if (city && !/^(?:my\s+(?:city|area|location|place)|here|outside|today|now)$/i.test(city)) {
      return city;
    }
  }
  const leadMatch = trimmed.match(
    /^([A-Z][a-zA-Z]+(?:\s+[A-Z][a-zA-Z]+){0,2})\s+(?:weath?er|wether|forecast|temperature)\b/,
  );
  if (leadMatch?.[1]) {
    const city = leadMatch[1].trim();
    if (!/^(?:Today|Tomorrow|Current|Local|Live|Check|Show|Tell|Give|What)$/i.test(city)) {
      return city;
    }
  }
  return undefined;
}

/** Format a live weather snapshot into a compact, factual prompt section. */
export function formatLiveWeatherBlock(w: LiveSystemWeather): string {
  const loc = w.location?.trim() || "your location";
  const parts = [
    `Live Weather (${loc}${w.local_time ? ` · Local ${w.local_time}` : ""}):`,
    `- Current: ${w.temp_c || "?"}°C${w.feels_like_c ? ` (feels like ${w.feels_like_c}°C)` : ""}, ${w.condition || "Unknown"}`,
    `- Details: High ${w.hi_c || "?"}°C / Low ${w.lo_c || "?"}°C, Humidity ${w.humidity_pct || "?"}%, Wind ${w.wind_kmph || "?"} km/h${typeof w.uv_index === "number" ? `, UV Index ${w.uv_index}` : ""}`,
  ];
  if (Array.isArray(w.hourly) && w.hourly.length > 0) {
    const hourlyStr = w.hourly
      .slice(0, 6)
      .map((h) => `${h.label}: ${h.temp}°C (${h.rain}% rain)`)
      .join(" | ");
    parts.push(`- Next hours: ${hourlyStr}`);
  }
  return parts.join("\n");
}

/** Detects which live personal data sources a chat message is asking about (multi-accent & typo-tolerant). */
export function detectPersonalToolNeeds(message: string): PersonalToolNeeds {
  const text = normalizeAccentText(message).trim();
  if (text.length < 4) {
    return {
      weather: false,
      calendar: false,
      email: false,
      whatsapp: false,
      github: false,
      social: false,
      connectors: false,
      feed: false,
      research: false,
      interests: false,
      relationships: false,
      mediaSharing: false,
      coding: false,
    };
  }
  return {
    weather: WEATHER_RE.test(text),
    calendar: CALENDAR_RE.test(text),
    email: EMAIL_RE.test(text),
    whatsapp: WHATSAPP_RE.test(text),
    github: GITHUB_RE.test(text),
    social: SOCIAL_RE.test(text),
    connectors: CONNECTORS_RE.test(text),
    feed: FEED_RE.test(text),
    research: RESEARCH_RE.test(text),
    interests: INTEREST_RE.test(text),
    relationships: RELATIONSHIP_RE.test(text),
    mediaSharing: MEDIA_SHARING_RE.test(text),
    coding: CODING_RE.test(text),
  };
}

export function hasAnyPersonalToolNeed(needs: PersonalToolNeeds): boolean {
  return (
    needs.weather ||
    needs.calendar ||
    needs.email ||
    needs.whatsapp ||
    needs.github ||
    needs.social ||
    needs.connectors ||
    needs.feed ||
    needs.research ||
    needs.interests ||
    needs.relationships ||
    needs.mediaSharing ||
    needs.coding
  );
}

export interface DetectedChatRelationshipSignal {
  displayName: string;
  relation?: string;
  mediaSharing?: "allow" | "ask" | "deny";
}

const KNOWN_RELATION_WORDS =
  "wife|husband|spouse|partner|mother|mom|mummy|father|dad|daughter|son|brother|sister|aunt|uncle|cousin|best\\s+friend|close\\s+friend|friend|business\\s+partner|colleague|coworker|manager|boss|client|house\\s+cleaner|cleaner|driver|doctor|lawyer";

const NAME_IS_REL_RE = new RegExp(
  `\\b([A-Z][a-z]{1,24}(?:\\s+[A-Z][a-z]{1,24})?)\\s+is\\s+(?:my|our)\\s+(${KNOWN_RELATION_WORDS})\\b`,
);
const MY_REL_IS_NAME_RE = new RegExp(
  `\\b(?:my|our)\\s+(${KNOWN_RELATION_WORDS})(?:'s\\s+name)?\\s+is\\s+([A-Z][a-z]{1,24}(?:\\s+[A-Z][a-z]{1,24})?)\\b`,
  "i",
);
const TAG_AS_REL_RE = new RegExp(
  `\\btag\\s+([A-Z][a-z]{1,24}(?:\\s+[A-Z][a-z]{1,24})?)\\s+as\\s+(?:my\\s+)?(${KNOWN_RELATION_WORDS})\\b`,
  "i",
);
const MEDIA_POLICY_WITH_RE =
  /\b(don'?t\s+share|never\s+share|no\s+media\s+sharing|block\s+media|ask\s+before\s+sharing|allow\s+(?:sharing\s+)?(?:photos?|pictures?|videos?|media)|share\s+(?:family\s+)?(?:photos?|pictures?|videos?|media))\b[^.\n]{0,40}\b(?:with|to)\s+([A-Z][a-z]{1,24}(?:\s+[A-Z][a-z]{1,24})?)/i;

/**
 * Deterministically detects explicit relationship statements ("Priya is my wife",
 * "my brother is Rahul", "tag Sam as friend") and media-sharing preferences
 * ("allow sharing photos with Priya", "don't share media with Alex") from a chat message.
 */
export function detectChatRelationshipAndMedia(message: string): DetectedChatRelationshipSignal | null {
  const text = message.trim();
  if (text.length < 6) return null;

  let displayName = "";
  let relation: string | undefined;
  let mediaSharing: "allow" | "ask" | "deny" | undefined;

  const m1 = NAME_IS_REL_RE.exec(text);
  const m2 = !m1 ? MY_REL_IS_NAME_RE.exec(text) : null;
  const m3 = !m1 && !m2 ? TAG_AS_REL_RE.exec(text) : null;
  if (m1) {
    displayName = m1[1]!.trim();
    relation = normalizeRelationValue(m1[2]!);
  } else if (m2) {
    relation = normalizeRelationValue(m2[1]!);
    displayName = m2[2]!.trim();
  } else if (m3) {
    displayName = m3[1]!.trim();
    relation = normalizeRelationValue(m3[2]!);
  }

  const mm = MEDIA_POLICY_WITH_RE.exec(text);
  if (mm) {
    const verb = mm[1]!.toLowerCase();
    mediaSharing =
      verb.includes("don") || verb.includes("never") || verb.includes("no ") || verb.includes("block")
        ? "deny"
        : verb.includes("ask")
          ? "ask"
          : "allow";
    if (!displayName) {
      displayName = mm[2]!.trim();
    }
  } else if (displayName && /\b(?:allow|can|ok\s+to)\s+shar\w*\s+(?:photos?|videos?|media)\b/i.test(text)) {
    mediaSharing = "allow";
  } else if (displayName && /\b(?:don'?t|never|no)\s+shar\w*\s+(?:photos?|videos?|media)\b/i.test(text)) {
    mediaSharing = "deny";
  }

  if (!displayName || (!relation && !mediaSharing)) return null;
  return { displayName, ...(relation ? { relation } : {}), ...(mediaSharing ? { mediaSharing } : {}) };
}

interface EpisodicItem {
  id?: string;
  event_id?: string;
  platform?: string;
  action_kind?: string;
  contact_id?: string | null;
  distilled_signal?: string;
  title?: string;
  summary?: string;
  sender?: string;
  from?: string;
  subject?: string;
  ts?: string | number;
  timestamp?: string | number;
  created_at?: number;
  occurred_at?: number;
  snippet?: string;
  text?: string;
}

function episodicTimestampMs(e: EpisodicItem): number {
  const raw = e.ts ?? e.occurred_at ?? e.created_at ?? e.timestamp;
  if (typeof raw === "number" && raw > 0) return raw > 1e12 ? raw : raw * 1000;
  if (typeof raw === "string" && raw.trim()) {
    const ms = Date.parse(raw);
    if (!Number.isNaN(ms)) return ms;
  }
  return 0;
}

function formatEpisodicLine(label: string, e: EpisodicItem): string {
  const when = formatWhen(e.ts ?? e.occurred_at ?? e.created_at ?? e.timestamp);
  const signal = (e.distilled_signal || e.summary || e.snippet || e.text || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 220);
  const head = e.title || e.subject || e.sender || e.from || e.contact_id || e.action_kind || label;
  if (signal && head && !signal.toLowerCase().startsWith(head.toLowerCase())) {
    return `- [${label}${when ? ` · ${when}` : ""}] ${head} — ${signal}`;
  }
  return `- [${label}${when ? ` · ${when}` : ""}] ${signal || head}`;
}

function formatWhen(ts: string | number | null | undefined): string {
  if (typeof ts === "number" && ts > 0) {
    const ms = ts > 1e12 ? ts : ts * 1000;
    return new Date(ms).toLocaleString([], {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }
  if (typeof ts === "string" && ts.trim()) {
    const parsed = Date.parse(ts);
    if (!Number.isNaN(parsed)) {
      return new Date(parsed).toLocaleString([], {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
    }
    return ts.trim();
  }
  return "";
}

async function fetchAllFeedCards(signal?: AbortSignal): Promise<ActivityCard[]> {
  try {
    const res = await inagentHttp("GET", "/v1/personal/feed?all=true", undefined, signal);
    if (!res.ok) return [];
    const parsed = (res.data ?? {}) as { cards?: unknown };
    return Array.isArray(parsed.cards) ? (parsed.cards as ActivityCard[]) : [];
  } catch {
    return [];
  }
}

export interface TrackedInterestItem {
  id: string;
  kind?: string;
  symbol?: string;
  name: string;
  status?: string;
  watch_rules?: { breaking_news_alerts?: boolean };
}

export interface WatchAlertItem {
  title?: string;
  summary?: string;
  topic?: string;
  ts?: string;
  created_at?: string;
}

export interface ResearchRowItem {
  source?: string;
  title?: string;
  url?: string;
  summary?: string;
  date?: string;
  metrics?: Record<string, unknown>;
}

export interface TrackedRelationshipItem {
  contact_id: string;
  display_name: string;
  relation: string;
  tier?: string;
  channels?: Record<string, string>;
  tone_notes?: string;
  reply_policy?: string;
}

export interface DnaIdentityRow {
  field_id?: string;
  value?: string;
  superseded_by?: string | null;
}

async function fetchDnaPersonalSlice(signal?: AbortSignal): Promise<{
  episodic: EpisodicItem[];
  interests: TrackedInterestItem[];
  relationships: TrackedRelationshipItem[];
  identity: DnaIdentityRow[];
}> {
  try {
    const raw = (await engineJson("/v1/memory/dna/snapshot", { signal, timeoutMs: 6_000 })) as {
      snapshot?: {
        dna_events_episodic?: unknown;
        dna_interests_holdings?: unknown;
        dna_relationships?: unknown;
        dna_identity?: unknown;
      };
      dna_events_episodic?: unknown;
      dna_interests_holdings?: unknown;
      dna_relationships?: unknown;
      dna_identity?: unknown;
    };
    const ep = raw?.snapshot?.dna_events_episodic ?? raw?.dna_events_episodic;
    const ints = raw?.snapshot?.dna_interests_holdings ?? raw?.dna_interests_holdings;
    const rels = raw?.snapshot?.dna_relationships ?? raw?.dna_relationships;
    const ident = raw?.snapshot?.dna_identity ?? raw?.dna_identity;
    return {
      episodic: Array.isArray(ep) ? (ep as EpisodicItem[]) : [],
      interests: Array.isArray(ints) ? (ints as TrackedInterestItem[]) : [],
      relationships: Array.isArray(rels) ? (rels as TrackedRelationshipItem[]) : [],
      identity: Array.isArray(ident) ? (ident as DnaIdentityRow[]) : [],
    };
  } catch {
    return { episodic: [], interests: [], relationships: [], identity: [] };
  }
}

const BROAD_FINANCE_MSG_RE =
  /\b(?:finance|financial|markets?|market\s+(?:update|summary|overview|today|news|scenario)|global\s+markets?|macro|economy|crypto\s+market|how\s+are\s+markets?)\b/i;

/** Build a DNA-guided research query when the user asks broadly about finance/markets
 *  so Watchman pulls THEIR DNA-tracked symbols/interests + global macro (zero hardcoded assets). */
function buildDnaAwareResearchQuery(
  message: string,
  interests: readonly TrackedInterestItem[],
  identity: readonly DnaIdentityRow[],
): string {
  const clean = message.replace(/\s+/g, " ").trim();
  if (!BROAD_FINANCE_MSG_RE.test(clean)) return clean;
  const dnaTerms: string[] = [];
  const seen = new Set<string>();
  const pushTerm = (raw: string) => {
    const t = raw.trim();
    if (!t || t.length > 32) return;
    const k = t.toLowerCase();
    if (seen.has(k)) return;
    seen.add(k);
    dnaTerms.push(t);
  };
  for (const item of interests) {
    if (item.symbol) pushTerm(item.symbol);
    else if (item.name) pushTerm(item.name);
  }
  for (const row of identity) {
    if (row.superseded_by) continue;
    const fid = String(row.field_id ?? "").toLowerCase();
    if (fid.includes("hobb") || fid.includes("interest") || fid.includes("country")) {
      for (const part of String(row.value ?? "").split(/[,;|\n]+/)) {
        pushTerm(part);
      }
    }
  }
  if (!dnaTerms.length) return clean;
  return `${clean} (${dnaTerms.slice(0, 6).join(", ")} global indices gold forex)`.slice(0, 220);
}

async function fetchWatchAlerts(signal?: AbortSignal): Promise<WatchAlertItem[]> {
  try {
    const raw = (await engineJson("/v1/memory/dna/watch/alerts?limit=8", { signal, timeoutMs: 5_000 })) as {
      alerts?: unknown;
    };
    return Array.isArray(raw?.alerts) ? (raw.alerts as WatchAlertItem[]) : [];
  } catch {
    return [];
  }
}

async function fetchQuickResearch(
  query: string,
  signal?: AbortSignal,
  dnaSymbols: readonly string[] = [],
): Promise<ResearchRowItem[]> {
  const cleanQuery = query.replace(/\s+/g, " ").trim().slice(0, 220);
  if (!cleanQuery) return [];
  // 1. Prefer embedded Inveda one-call context bundle (markets, crypto, EDGAR, macro, news, dev_docs)
  //    which automatically falls back to local Inbrowse web reader when structured feeds are sparse —
  //    saving paid AI provider web-search tokens completely.
  //    When the user asks broadly about markets/finance AND has explicit DNA asset symbols (e.g. BTC),
  //    fetch THEIR DNA asset(s) AND broad global macro in parallel so `category: "auto"` never forces
  //    Crypto-only OR Macro-only!
  try {
    const isBroadFinance = BROAD_FINANCE_MSG_RE.test(cleanQuery);
    const primaryDnaSym = dnaSymbols.find((s) => /^[A-Za-z0-9^.=_-]{2,14}$/.test(s.trim()));
    if (isBroadFinance && primaryDnaSym) {
      const symUpper = primaryDnaSym.trim().toUpperCase();
      const isCrypto = ["BTC", "ETH", "SOL", "BNB", "XRP", "DOGE"].includes(symUpper) || symUpper.endsWith("-USD");
      const yahooSym = isCrypto && !symUpper.endsWith("-USD") ? `${symUpper}-USD` : symUpper;
      const [assetRes, macroRes] = await Promise.allSettled([
        engineJson("/v1/memory/research/context", {
          json: {
            category: isCrypto ? "crypto" : "equity",
            query: yahooSym,
            symbol: yahooSym,
            window: "24h",
            limit: 4,
            budget_ms: 6_000,
          },
          signal,
          timeoutMs: 10_000,
        }) as Promise<{ rows?: unknown; items?: unknown }>,
        engineJson("/v1/memory/research/context", {
          json: {
            category: "macro",
            query: "S&P 500 gold oil global markets indices forex",
            window: "24h",
            limit: 6,
            budget_ms: 6_000,
          },
          signal,
          timeoutMs: 10_000,
        }) as Promise<{ rows?: unknown; items?: unknown }>,
      ]);
      const combined: ResearchRowItem[] = [];
      for (const r of [assetRes, macroRes]) {
        if (r.status === "fulfilled") {
          const list = r.value?.rows ?? r.value?.items;
          if (Array.isArray(list)) combined.push(...(list as ResearchRowItem[]));
        }
      }
      if (combined.length > 0) return combined;
    }

    const ctxRaw = (await engineJson("/v1/memory/research/context", {
      json: {
        category: "auto",
        query: cleanQuery,
        window: "24h",
        limit: 6,
        budget_ms: 8_000,
      },
      signal,
      timeoutMs: 14_000,
    })) as { rows?: unknown; items?: unknown };
    const ctxList = ctxRaw?.rows ?? ctxRaw?.items;
    if (Array.isArray(ctxList) && ctxList.length > 0) {
      return ctxList as ResearchRowItem[];
    }
  } catch {
    // Fall through to multi-source /v1/memory/research.
  }
  // 2. Fallback to Inmem multi-source auto research (GitHub, HN, HF, packages, Inbrowse web).
  try {
    const raw = (await engineJson("/v1/memory/research", {
      json: { source: "auto", query: cleanQuery, limit: 8, days: 30 },
      signal,
      timeoutMs: 12_000,
    })) as { rows?: unknown; items?: unknown; results?: unknown };
    const list = raw?.rows ?? raw?.items ?? raw?.results;
    return Array.isArray(list) ? (list as ResearchRowItem[]) : [];
  } catch {
    return [];
  }
}

export function slugInterestId(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug ? `interest:${slug}` : "interest-item";
}

export interface PersonalContextDeps {
  fetchWeather?: (location?: string, signal?: AbortSignal) => Promise<LiveSystemWeather | null>;
  fetchCalendar?: (days: number) => Promise<SystemCalendarEvent[]>;
  fetchFeed?: (signal?: AbortSignal) => Promise<ActivityCard[]>;
  fetchEpisodic?: (signal?: AbortSignal) => Promise<EpisodicItem[]>;
  fetchInterests?: (signal?: AbortSignal) => Promise<TrackedInterestItem[]>;
  fetchRelationships?: (signal?: AbortSignal) => Promise<TrackedRelationshipItem[]>;
  fetchWatchAlerts?: (signal?: AbortSignal) => Promise<WatchAlertItem[]>;
  fetchResearch?: (query: string, signal?: AbortSignal) => Promise<ResearchRowItem[]>;
  fetchResearchTemplate?: (signal?: AbortSignal) => Promise<ResearchTemplateState | null>;
  fetchConnectorsContext?: (scope: string, signal?: AbortSignal) => Promise<LiveConnectorsContext | null>;
}

/**
 * Fetches live local Weather, Email, Calendar, WhatsApp, Research (Inveda global markets/crypto/news),
 * Tracked Interests, Relationships (with media sharing rules), and Feed context over pure HTTP +
 * native Calendar bridge so EVERY model (Z.AI API, OpenAI, Anthropic, Claude, Codex, Antigravity,
 * Incode) has real-time interconnected access with zero MCP.
 */
export async function fetchPersonalContextWithData(
  message: string,
  signal?: AbortSignal,
  deps: PersonalContextDeps = {},
  fallbackLiveContext?: LiveSystemContext | null,
): Promise<{ block: string; researchRows: ResearchRowItem[]; liveWeather: LiveSystemWeather | null }> {
  const needs = detectPersonalToolNeeds(message);
  const wantsDocument = isDocumentDraftRequest(message);
  if (!hasAnyPersonalToolNeed(needs) && !wantsDocument) {
    return { block: "", researchRows: [], liveWeather: null };
  }
  if (!hasAnyPersonalToolNeed(needs) && wantsDocument) {
    return {
      block: [
        "<watchman_live_personal_data>",
        "DOCUMENT / PAGE REQUEST DETECTED — REQUIRED ACTION:",
        "The user asked to draft, create, or edit a Watchman Document / Page. You MUST create and open it using Watchman's real Pages & Notes tool by including ONE fenced ```watchman``` JSON block:",
        "```watchman",
        '{"tool":"watchman_operator","args":{"action":"notes.create_explainer","input":{"title":"<Clear Document Title>","body":"<Complete structured Markdown document with headings, summary, and details>"}}}',
        "```",
        "If the user is editing ONLY ONE section of an existing document, call `notes.surgical_edit` instead so untouched sections are preserved:",
        "```watchman",
        '{"tool":"watchman_operator","args":{"action":"notes.surgical_edit","input":{"id":"<noteId>","instruction":"<exact section edit>"}}}',
        "```",
        "Write a concise 1-2 sentence confirmation in Chat alongside the tool block — Watchman will save the full document and open it in Watchman Pages automatically.",
        "</watchman_live_personal_data>",
      ].join("\n"),
      researchRows: [],
      liveWeather: null,
    };
  }

  const requestedWeatherLoc = needs.weather ? extractRequestedWeatherLocation(message) : undefined;
  const needFeed = needs.email || needs.whatsapp || needs.feed || needs.calendar || needs.github || needs.social;
  const needRel = needs.relationships || needs.mediaSharing;
  const needResearchTemplate = needs.feed || needs.research || needs.interests;
  const needConnectorsCtx = needs.github || needs.social || needs.connectors || needs.feed;
  const connectorScope =
    needs.connectors || needs.feed || (needs.github && needs.social)
      ? "all"
      : needs.github
        ? "github"
        : "social";
  const needDna = needs.email || needs.whatsapp || needs.calendar || needs.interests || needRel || needs.research;
  const useCombinedDna = needDna && !deps.fetchEpisodic && !deps.fetchInterests && !deps.fetchRelationships;
  const combinedDnaPromise = useCombinedDna ? fetchDnaPersonalSlice(signal) : Promise.resolve(null);

  const weatherPromise: Promise<LiveSystemWeather | null> = !needs.weather
    ? Promise.resolve(null)
    : deps.fetchWeather
      ? deps.fetchWeather(requestedWeatherLoc, signal).catch(() => null)
      : !requestedWeatherLoc && fallbackLiveContext?.weather?.temp_c
        ? Promise.resolve(fallbackLiveContext.weather)
        : fetchLiveSystemContext(signal, requestedWeatherLoc)
            .then((r) => (r.ok ? r.data.weather : null))
            .catch(() => fallbackLiveContext?.weather ?? null);

  const [
    liveWeather,
    calendarEvents,
    feedCards,
    combinedDna,
    customEpisodic,
    customInterests,
    customRelationships,
    watchAlerts,
    researchRows,
    researchTemplate,
    connectorsCtx,
    codingSnapshot,
  ] = await Promise.all([
    weatherPromise,
    needs.calendar
      ? (deps.fetchCalendar ?? fetchSystemCalendarEvents)(14).catch(() => [] as SystemCalendarEvent[])
      : Promise.resolve([] as SystemCalendarEvent[]),
    needFeed
      ? (deps.fetchFeed ?? fetchAllFeedCards)(signal).catch(() => [] as ActivityCard[])
      : Promise.resolve([] as ActivityCard[]),
    combinedDnaPromise,
    !useCombinedDna && (needs.email || needs.whatsapp || needs.calendar)
      ? (deps.fetchEpisodic
          ? deps.fetchEpisodic(signal)
          : fetchDnaPersonalSlice(signal).then((d) => d.episodic)
        ).catch(() => [] as EpisodicItem[])
      : Promise.resolve([] as EpisodicItem[]),
    !useCombinedDna && needs.interests
      ? (deps.fetchInterests
          ? deps.fetchInterests(signal)
          : fetchDnaPersonalSlice(signal).then((d) => d.interests)
        ).catch(() => [] as TrackedInterestItem[])
      : Promise.resolve([] as TrackedInterestItem[]),
    !useCombinedDna && needRel
      ? (deps.fetchRelationships
          ? deps.fetchRelationships(signal)
          : fetchDnaPersonalSlice(signal).then((d) => d.relationships)
        ).catch(() => [] as TrackedRelationshipItem[])
      : Promise.resolve([] as TrackedRelationshipItem[]),
    needs.interests
      ? (deps.fetchWatchAlerts ?? fetchWatchAlerts)(signal).catch(() => [] as WatchAlertItem[])
      : Promise.resolve([] as WatchAlertItem[]),
    needs.research
      ? (async () => {
          const dna = await combinedDnaPromise;
          const dnaAwareQuery =
            dna && !deps.fetchResearch
              ? buildDnaAwareResearchQuery(message, dna.interests, dna.identity)
              : message;
          const dnaSymbols = dna
            ? dna.interests.map((it) => it.symbol?.trim() || "").filter(Boolean)
            : [];
          return (
            deps.fetchResearch
              ? deps.fetchResearch(dnaAwareQuery, signal)
              : fetchQuickResearch(dnaAwareQuery, signal, dnaSymbols)
          ).catch(() => [] as ResearchRowItem[]);
        })()
      : Promise.resolve([] as ResearchRowItem[]),
    needResearchTemplate
      ? (deps.fetchResearchTemplate
          ? deps.fetchResearchTemplate(signal)
          : fetchResearchTemplate(signal).then((r) => (r.ok ? r.data : null))
        ).catch(() => null)
      : Promise.resolve(null),
    needConnectorsCtx
      ? (deps.fetchConnectorsContext
          ? deps.fetchConnectorsContext(connectorScope, signal)
          : fetchLiveConnectorsContext(connectorScope, signal)
        ).catch(() => null)
      : Promise.resolve(null),
    needs.coding
      ? buildLiveCodingSnapshot(signal).catch(() => null)
      : Promise.resolve(null),
  ]);

  const episodic = combinedDna ? combinedDna.episodic : customEpisodic;
  const interests = combinedDna ? combinedDna.interests : customInterests;
  const relationships = combinedDna ? combinedDna.relationships : customRelationships;
  const sortedEpisodic = [...episodic].sort((a, b) => episodicTimestampMs(b) - episodicTimestampMs(a));

  const sections: string[] = [
    "<watchman_live_personal_data>",
    "Watchman fetched this LIVE personal data from the user's connected local services (Inagent + Inmem + Inveda + System Calendar + OAuth + Watchman Browser Sessions) for this turn. Answer directly from this real data — NEVER claim you lack tools or access to weather, markets, email, calendar, WhatsApp, GitHub, X, LinkedIn, or Reddit when connected below.",
    `Local clock right now: ${new Date().toLocaleString([], { weekday: "long", year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}`,
  ];

  if (needs.weather) {
    if (liveWeather && (liveWeather.temp_c || liveWeather.condition)) {
      sections.push(formatLiveWeatherBlock(liveWeather));
    } else {
      sections.push(
        `Live Weather (${requestedWeatherLoc || "current location"}): weather service did not return data right now (you may retry with \`\`\`watchman_tool\`\`\` {"tool":"get_weather","location":"<city>"} or let the user know).`,
      );
    }
  }

  if (connectorsCtx?.connected_accounts?.length) {
    const accLines = connectorsCtx.connected_accounts.map((a) => {
      const state = a.connected ? "CONNECTED" : "not connected";
      const acct = a.account ? ` (${a.account})` : "";
      const meta = [a.auth, a.mode ? `mode:${a.mode}` : ""].filter(Boolean).join(", ");
      return `- ${a.connector}${acct}: ${state}${meta ? ` [${meta}]` : ""}`;
    });
    sections.push(`Connected Accounts & Connectors Status:\n${accLines.join("\n")}`);
  }

  if (needs.calendar) {
    const calCards = feedCards.filter(
      (c) => c.kind === "calendar" || String(c.connector ?? "").toLowerCase().includes("calendar"),
    );
    const calEpisodic = sortedEpisodic
      .filter((e) => String(e.platform ?? "").toLowerCase().includes("calendar"))
      .slice(0, 8);
    if (calendarEvents.length > 0 || calCards.length > 0 || calEpisodic.length > 0) {
      const lines = [
        ...calendarEvents.slice(0, 12).map((ev) => {
          const loc = ev.location ? ` @ ${ev.location}` : "";
          return `- [Calendar: ${ev.calendarName}] ${ev.startIso} -> ${ev.endIso} · ${ev.title}${loc}`;
        }),
        ...calCards.slice(0, 8).map((c) => {
          const when = formatWhen(c.timestamp ?? c.created_at_unix);
          return `- [Calendar Feed${when ? ` · ${when}` : ""}] ${c.title}${c.body ? ` — ${c.body.slice(0, 180)}` : ""}`;
        }),
        ...calEpisodic.map((e) => formatEpisodicLine("Calendar DNA", e)),
      ];
      sections.push(`Upcoming Calendar Events (next 14 days):\n${lines.join("\n")}`);
    } else {
      sections.push("Upcoming Calendar Events (next 14 days): 0 upcoming events found in connected Apple Calendar / Calendar feed.");
    }
  }

  if (needs.email) {
    const emailCards = feedCards.filter((c) => {
      const conn = String(c.connector ?? "").toLowerCase();
      return conn.includes("mail") || conn === "gmail" || conn === "email" || conn === "imap";
    });
    const emailEpisodic = sortedEpisodic
      .filter((e) => {
        const p = String(e.platform ?? "").toLowerCase();
        return p.includes("mail") || p === "gmail" || p === "email" || p === "imap";
      })
      .slice(0, 15);

    const lines: string[] = [];
    for (const c of emailCards.slice(0, 12)) {
      const when = formatWhen(c.timestamp ?? c.created_at_unix);
      const preview = (c.body || "").replace(/\s+/g, " ").trim().slice(0, 200);
      lines.push(`- [Inbox Card${when ? ` · ${when}` : ""}] ${c.title}${preview ? ` — ${preview}` : ""}`);
    }
    for (const e of emailEpisodic.slice(0, 12)) {
      lines.push(formatEpisodicLine("Email DNA", e));
    }
    if (lines.length > 0) {
      sections.push(`Recent Emails (from connected Gmail / Apple Mail via Inagent & DNA):\n${lines.join("\n")}`);
    } else {
      sections.push("Recent Emails: 0 recent inbox alert cards or episodic emails found right now (you can offer to run a fresh inbox sync via ```watchman```).");
    }
  }

  if (needs.whatsapp) {
    const waCards = feedCards.filter((c) => String(c.connector ?? "").toLowerCase().includes("whatsapp"));
    const waEpisodic = sortedEpisodic
      .filter((e) => String(e.platform ?? "").toLowerCase().includes("whatsapp"))
      .slice(0, 15);
    const lines: string[] = [];
    for (const c of waCards.slice(0, 12)) {
      const when = formatWhen(c.timestamp ?? c.created_at_unix);
      const preview = (c.body || "").replace(/\s+/g, " ").trim().slice(0, 200);
      lines.push(`- [WhatsApp${when ? ` · ${when}` : ""}] ${c.title}${preview ? ` — ${preview}` : ""}`);
    }
    for (const e of waEpisodic.slice(0, 12)) {
      lines.push(formatEpisodicLine("WhatsApp DNA", e));
    }
    if (lines.length > 0) {
      sections.push(`Recent WhatsApp Messages:\n${lines.join("\n")}`);
    } else {
      sections.push("Recent WhatsApp Messages: 0 recent WhatsApp messages found in the local feed/DNA right now.");
    }
  }

  if (needs.github || (connectorsCtx?.github && (needs.connectors || needs.feed))) {
    const gh = connectorsCtx?.github;
    if (gh?.connected) {
      const lines: string[] = [];
      const orgText = gh.orgs?.length ? ` · orgs: ${gh.orgs.join(", ")}` : "";
      lines.push(`Account: @${gh.login || "connected"} (${gh.auth_source || "oauth"})${orgText}`);
      const notifs = gh.notifications ?? [];
      if (notifs.length > 0) {
        lines.push("Unread Notifications:");
        for (const n of notifs.slice(0, 10)) {
          lines.push(`- [${n.kind} · ${n.repo}] ${n.title} (${n.reason}) — ${n.html_url}`);
        }
      }
      const issues = gh.open_issues_and_prs ?? [];
      if (issues.length > 0) {
        lines.push("Open Issues & Pull Requests (personal + org repos):");
        for (const it of issues.slice(0, 15)) {
          const kind = it.is_pr ? "PR" : "Issue";
          lines.push(`- [${kind} #${it.number} · ${it.repo}] ${it.title} (by @${it.author}) — ${it.html_url}`);
        }
      } else {
        lines.push("Open Issues & Pull Requests: 0 open issues/PRs found across personal & org repos right now.");
      }
      const repos = gh.repos ?? [];
      if (repos.length > 0) {
        const repoNames = repos.slice(0, 10).map((r) => `${r.full_name} (${r.open_issues_count} open)`);
        lines.push(`Recently Active Repos: ${repoNames.join(", ")}`);
      }
      if (gh.warning) lines.push(`Note: ${gh.warning}`);
      sections.push(`Live GitHub Activity:\n${lines.join("\n")}`);
    } else if (needs.github) {
      sections.push(
        `Live GitHub Activity: ${gh?.warning || "GitHub is not connected yet — open Settings -> Connectors -> GitHub to connect."}`,
      );
    }
  }

  if (needs.social || (needs.connectors && (connectorsCtx?.x || connectorsCtx?.linkedin || connectorsCtx?.reddit))) {
    const x = connectorsCtx?.x;
    if (x) {
      const xLines: string[] = [];
      if (x.connected && x.has_session_cookie) {
        xLines.push(`Account: ${x.account || "Signed in"} (Watchman browser cookies active)`);
        const items = x.items ?? [];
        if (items.length > 0) {
          xLines.push("Recent Notifications & Mentions:");
          for (const it of items.slice(0, 8)) {
            const who = it.author_handle ? `@${it.author_handle}` : it.author_name || "X";
            const link = it.url ? ` — ${it.url}` : "";
            xLines.push(`- [${it.kind}] ${who}: ${it.text}${link}`);
          }
        } else {
          xLines.push("0 recent notifications/mentions returned right now.");
        }
        if (x.warning) xLines.push(`Note: ${x.warning}`);
      } else {
        xLines.push(x.warning || "X is not signed in — open Settings -> Connectors -> X.");
      }

      const g = x.growth;
      if (g) {
        xLines.push(
          `X Growth & Niche Visibility Intelligence (niche: ${g.niche_topics.join(", ") || "auto"}; auth: ${g.auth_mode}):`,
        );
        if (g.niche_stats && g.niche_stats.post_count > 0) {
          const vel = g.niche_stats.velocity_per_hour != null ? ` (${g.niche_stats.velocity_per_hour}/h)` : "";
          xLines.push(
            `- Niche Pulse: ${g.niche_stats.post_count} posts sampled${vel} · likes ${g.niche_stats.total_likes} (median ${g.niche_stats.median_likes}) · replies ${g.niche_stats.total_replies} · reposts ${g.niche_stats.total_reposts} · verified ${g.niche_stats.verified_share_pct}% · sentiment: ${g.niche_stats.sentiment_label} (${g.niche_stats.sentiment_score})`,
          );
        }
        if (g.trending_hashtags?.length) {
          xLines.push("Trending Niche #Hashtags:");
          for (const ht of g.trending_hashtags.slice(0, 8)) {
            const badge = ht.is_new ? " [NEW]" : "";
            xLines.push(
              `- ${ht.tag}${badge} (${ht.mentions} mentions, score ${ht.engagement_score}) — ${ht.sample_topic}`,
            );
          }
        }
        if (g.trends?.length) {
          xLines.push("Live X Trends & Why They're Trending:");
          for (const tr of g.trends.slice(0, 6)) {
            const flags = [tr.is_niche_match ? "NICHE" : "", tr.is_new ? "NEW" : ""].filter(Boolean).join(",");
            const vol = tr.tweet_volume ? ` (${tr.tweet_volume.toLocaleString()} posts)` : "";
            const why = tr.why_trending ? ` — ${tr.why_trending}` : "";
            xLines.push(`- ${tr.name}${flags ? ` [${flags}]` : ""}${vol}${why}`);
          }
        }
        if (g.post_changes?.length) {
          xLines.push("What Happened to Your Posts Since Last Check:");
          for (const ch of g.post_changes.slice(0, 6)) {
            xLines.push(`- ${ch}`);
          }
        }
        if (g.my_posts?.length) {
          const h = g.account_health;
          const gap = h?.hours_since_last_post != null ? ` · last post ${h.hours_since_last_post}h ago` : "";
          xLines.push(
            `Your Recent Posts Performance (${h?.posts_last_7d ?? g.my_posts.length} in last 7d${gap} · avg score ${h?.avg_engagement_score ?? 0}):`,
          );
          for (const p of g.my_posts.slice(0, 5)) {
            const deltas = [
              p.delta_likes > 0 ? `+${p.delta_likes} likes` : "",
              p.delta_replies > 0 ? `+${p.delta_replies} replies` : "",
              p.delta_reposts > 0 ? `+${p.delta_reposts} reposts` : "",
            ]
              .filter(Boolean)
              .join(", ");
            xLines.push(
              `- "${p.text.slice(0, 100)}" (${p.likes}L / ${p.replies}R / ${p.retweets}RT${deltas ? ` · NEW: ${deltas}` : ""}) — ${p.status_note} (${p.url})`,
            );
          }
        }
        if (g.reply_opportunities?.length) {
          xLines.push("High-Leverage Niche Threads to Reply To (for Reach):");
          for (const op of g.reply_opportunities.slice(0, 4)) {
            xLines.push(
              `- @${op.author_handle}${op.author_verified ? " [verified]" : ""}: "${op.text.slice(0, 120)}" — ${op.why_reply} (${op.url})`,
            );
          }
        }
        if (g.draft_suggestions?.length) {
          xLines.push("Ready-to-Post Visibility Drafts (Draft-First — offer to queue for approval, NEVER auto-post):");
          for (const d of g.draft_suggestions.slice(0, 4)) {
            xLines.push(`- [${d.style} · ${d.char_count} chars] ${d.draft_text} (${d.why_it_works})`);
          }
        }
        if (g.growth_recommendations?.length) {
          xLines.push("What More You Need to Grow Visibility:");
          for (const rec of g.growth_recommendations.slice(0, 5)) {
            xLines.push(`- ${rec}`);
          }
        }
      }
      sections.push(`Live X (Twitter) Account, Niche Trends & Growth Copilot:\n${xLines.join("\n")}`);
    }

    const li = connectorsCtx?.linkedin;
    if (li && (/\blinkedin\b/i.test(message) || needs.connectors || (li.messages?.length ?? 0) > 0)) {
      const liLines: string[] = [];
      if (li.connected && li.has_session_cookie) {
        liLines.push(`Account: ${li.account || "Signed in"} (Watchman browser cookies active · Draft-only mode)`);
        for (const m of (li.messages ?? []).slice(0, 8)) {
          liLines.push(`- ${m.sender}${m.unread ? " [UNREAD]" : ""}: ${m.text}`);
        }
        if (!li.messages?.length) liLines.push("0 recent LinkedIn messages found.");
      } else {
        liLines.push(li.warning || "LinkedIn session needs sign-in in Settings -> Connectors -> LinkedIn.");
      }
      sections.push(`Live LinkedIn Account & Messages:\n${liLines.join("\n")}`);
    }

    const rd = connectorsCtx?.reddit;
    if (rd && (/\breddit\b/i.test(message) || needs.connectors || (rd.messages?.length ?? 0) > 0)) {
      const rdLines: string[] = [];
      if (rd.connected && rd.has_session_cookie) {
        rdLines.push(`Account: ${rd.account || "Signed in"} (Watchman browser cookies active)`);
        for (const m of (rd.messages ?? []).slice(0, 8)) {
          rdLines.push(`- u/${m.sender}${m.unread ? " [UNREAD]" : ""}: ${m.text}`);
        }
        if (!rd.messages?.length) rdLines.push("Signed in; no new unread Reddit inbox items right now.");
      } else {
        rdLines.push(rd.warning || "Reddit session needs sign-in in Settings -> Connectors -> Reddit.");
      }
      sections.push(`Live Reddit Account & Inbox:\n${rdLines.join("\n")}`);
    }

    const sg = connectorsCtx?.social_growth;
    if (sg) {
      const sgLines: string[] = [
        `Platforms Covered: ${(sg.platforms_covered ?? []).join(", ")} · Niche: ${(sg.niche_topics ?? []).join(", ")}`,
      ];
      if (sg.cross_platform_trends?.length) {
        sgLines.push("Cross-Platform Converging Trends (Multi-Channel Reach Multipliers):");
        for (const t of sg.cross_platform_trends.slice(0, 5)) {
          sgLines.push(`- ${t.topic} [${t.platforms.join(" + ")}] — ${t.why_trending}`);
        }
      }
      if (sg.opportunities?.length) {
        sgLines.push("Top Cross-Platform Conversations to Engage On (X / Reddit / YouTube / HN):");
        for (const op of sg.opportunities.slice(0, 6)) {
          sgLines.push(
            `- [${op.platform} · ${op.community_or_handle}] "${op.title}" (rel ${op.relevance_score}/100) — ${op.why_engage} (${op.url})`,
          );
        }
      }
      if (sg.cross_platform_drafts?.length) {
        sgLines.push("Cross-Platform Repurposed Drafts (Policy-Checked · Draft-First Approval Only):");
        for (const d of sg.cross_platform_drafts.slice(0, 4)) {
          const assist = d.assisted_submit_required ? " · assisted human submit" : "";
          const comm = d.target_community ? ` · ${d.target_community}` : "";
          sgLines.push(`- [${d.platform}/${d.style}${comm}${assist}] ${d.draft_text}`);
        }
      }
      if (sg.own_post_changes?.length) {
        sgLines.push("Cross-Platform Own-Post Changes Since Last Check:");
        for (const ch of sg.own_post_changes.slice(0, 5)) {
          sgLines.push(`- ${ch}`);
        }
      }
      if (sg.current_streak_days != null || sg.scheduled_posts?.length) {
        const activeSched = (sg.scheduled_posts ?? []).filter((p) => p.status === "scheduled").length;
        sgLines.push(
          `Posting Streak & Schedule: current ${sg.current_streak_days ?? 0}d (best ${sg.longest_streak_days ?? 0}d) · ${activeSched} scheduled post(s) queued.`,
        );
      }
      if (sg.growth_playbook?.length) {
        sgLines.push("Unified Multi-Platform Growth Playbook:");
        for (const step of sg.growth_playbook.slice(0, 5)) {
          sgLines.push(`- ${step}`);
        }
      }
      sections.push(`Cross-Platform Social Media Growth Copilot:\n${sgLines.join("\n")}`);
    }
  }

  if (needs.feed && !needs.email && !needs.whatsapp) {
    if (feedCards.length > 0) {
      const lines = feedCards.slice(0, 12).map((c) => {
        const when = formatWhen(c.timestamp ?? c.created_at_unix);
        const isRich =
          c.kind === "trend" || c.connector === "research" || c.connector.startsWith("briefing");
        const preview = sanitizeResearchText(c.body || "").slice(0, isRich ? 1400 : 280);
        return `- [${c.connector}/${c.kind}${when ? ` · ${when}` : ""}] ${sanitizeResearchText(c.title)}${preview ? `\n  ${preview.replace(/\n/g, "\n  ")}` : ""}`;
      });
      sections.push(`Recent Personal Assistant Feed:\n${lines.join("\n")}`);
    } else {
      sections.push("Recent Personal Assistant Feed: 0 pending items right now.");
    }
  }

  const templateFindings = (researchTemplate?.items ?? []).filter((item) => item.last_finding?.trim());
  if (templateFindings.length > 0) {
    const tLines = templateFindings.slice(0, 12).map((item) => {
      return `- ${item.topic}: ${sanitizeResearchText(item.last_finding!)}`;
    });
    sections.push(
      `Live Research Radar summaries for the owner's tracked interests (summarize conversationally like a human assistant — NEVER read raw headlines or point scores aloud):\n${tLines.join("\n")}`,
    );
  }

  if (needs.interests) {
    const lines = interests.slice(0, 15).map((item) => {
      const sym = item.symbol ? ` (${item.symbol})` : "";
      const alerts = item.watch_rules?.breaking_news_alerts ? " · auto-updates ON" : "";
      return `- [${item.kind || "topic"} / ${item.status || "watching"}] ${item.name}${sym} [id: ${item.id}]${alerts}`;
    });
    if (lines.length > 0) {
      sections.push(`Tracked Interests & Watchlist (User DNA):\n${lines.join("\n")}`);
    } else {
      sections.push("Tracked Interests & Watchlist (User DNA): 0 saved interests yet. Save any interest the user mentions using track_interest.");
    }
    if (watchAlerts.length > 0) {
      const alertLines = watchAlerts.slice(0, 6).map((a) => {
        const when = formatWhen(a.ts ?? a.created_at);
        const head = a.title || a.topic || "Watch Alert";
        const body = (a.summary || "").replace(/\s+/g, " ").trim().slice(0, 180);
        return `- [Interest Update${when ? ` · ${when}` : ""}] ${head}${body ? ` — ${body}` : ""}`;
      });
      sections.push(`Recent Proactive Interest Updates:\n${alertLines.join("\n")}`);
    }
  }

  if (needs.research) {
    if (researchRows.length > 0) {
      const rLines = researchRows.slice(0, 8).map((r) => {
        const src = r.source ? `[${r.source}] ` : "";
        const dt = r.date ? ` (${r.date})` : "";
        const title = r.title || "Result";
        const url = r.url ? ` — ${r.url}` : "";
        const sum = (r.summary || "").replace(/\s+/g, " ").trim().slice(0, 240);
        return `- ${src}${title}${dt}${url}${sum ? ` · ${sum}` : ""}`;
      });
      sections.push(
        `Live Research Results (Watchman embedded Inveda + Inbrowse via local Inmem — zero AI search tokens; answer directly from this live data and DO NOT invoke paid external AI WebSearch tools when these results already answer the user):\n${rLines.join("\n")}`,
      );
    } else {
      sections.push(
        "Live Research (Inveda + Inbrowse): 0 rows returned from quick local lookup; prefer Watchman's local research tool (`deep_research`) before any paid external search.",
      );
    }
  }

  if (needRel) {
    const rankedRels = rankRelationshipsForContext(relationships);
    if (rankedRels.length > 0) {
      const relLines = rankedRels.slice(0, 20).map((r) => {
        const chans = Object.keys(r.channels ?? {}).filter(Boolean);
        const chanText = chans.length ? ` · channels: ${chans.join(", ")}` : "";
        const media = readMediaSharingPolicy(r.tone_notes);
        const aliases = readRelationshipAliases(r.tone_notes);
        const aka = aliases.length ? ` [aka: ${aliases.join(", ")}]` : "";
        return `- ${r.display_name}${aka} (${formatRelationLabel(r.relation)}, tier: ${r.tier || "normal"}, media_sharing: ${media}${chanText})`;
      });
      sections.push(`Connected Relationships & Media Sharing Rules (Email / WhatsApp / Chat DNA):\n${relLines.join("\n")}`);
    } else {
      sections.push(
        "Connected Relationships & Media Sharing Rules: 0 tagged relationships yet. If the user names a relationship or media-sharing rule, save it using set_relationship.",
      );
    }
  }

  if (needs.coding && codingSnapshot) {
    sections.push(codingSnapshot.text);
  }

  const recentReversals = listUmaReversals(4);
  if (recentReversals.length > 0) {
    sections.push(
      `Recent Reversible Uma Actions (if the user says undo/revert/close/reinstate, call computer_undo):\n${recentReversals
        .map((r, idx) => `${idx + 1}. [${r.kind}] ${r.label}`)
        .join("\n")}`,
    );
  }

  sections.push(
    [
      "If the user asks to sync their inbox/calendar, draft or send a reply/social post, clean up emails, create a calendar event, save/remove a tracked interest, update a contact's relationship/media-sharing rule, perform Watchman Operator actions (start/send/draft coding sessions, create/update Notes, create git worktrees, organize session folders), OR perform Incu Computer-Use desktop/browser actions (open apps, open Chrome/Safari + famous social/productivity sites like x/x_post/linkedin/instagram/facebook/youtube/youtube_studio/reddit/tiktok/threads/gmail/google_docs_new/notion/canva/github/google/maps/amazon, copy/paste clipboard, open/write docs, organize Downloads/Desktop folders, drive desktop UI, prepare social posts with images, or stop computer use), include ONE fenced ```watchman``` JSON-lines block (executed via Watchman's fast local HTTP API and stripped before display). For `draft_reply`, ALWAYS write the exact finished, ready-to-send message inside `draft_text` (zero extra tokens — NEVER put a prompt instruction inside `draft_text`!):",
      "```watchman",
      '{"tool":"sync_inbox","args":{}}',
      '{"tool":"draft_reply","args":{"platform":"whatsapp","contact_name":"Marjorie","target":"Marjorie","is_reply":true,"draft_text":"<exact finished ready-to-send message>"}}',
      '{"tool":"draft_reply","args":{"platform":"email","target":"person@example.com","subject":"Re: ...","draft_text":"<exact finished ready-to-send message>"}}',
      '{"tool":"create_calendar_event","args":{"title":"Meeting","start_iso":"2026-12-05T10:00:00Z","end_iso":"2026-12-05T11:00:00Z"}}',
      '{"tool":"track_interest","args":{"name":"AI Agents","kind":"topic","breaking_news_alerts":true}}',
      '{"tool":"remove_interest","args":{"id":"interest:ai-agents"}}',
      '{"tool":"set_relationship","args":{"display_name":"My Queen of Heart","aliases":["Marjorie"],"relation":"wife","channel":"whatsapp","media_sharing":"allow"}}',
      '{"tool":"save_dna_field","args":{"field_id":"food.food_likes","group":"food","value":"Spicy Indian food"}}',
      '{"tool":"coding_send","args":{"project":"watchman","prompt":"<clear coding instruction routed via Smart Auto queue/steer>"}}',
      '{"tool":"coding_draft","args":{"project":"watchman","prompt":"<draft prompt placed in coding composer for review>"}}',
      '{"tool":"sessions_start","args":{"project":"watchman","prompt":"<task to launch in a new coding session>","harness":"codex","reveal":true}}',
      '{"tool":"notes_write","args":{"title":"Sprint Plan","body":"Markdown note body","tags":["work"]}}',
      '{"tool":"worktrees_create","args":{"project":"watchman","branch":"feat/my-branch","base":"HEAD"}}',
      '{"tool":"folders_move","args":{"project":"watchman","session_id":"<id>","new_folder_name":"Research"}}',
      '{"tool":"computer_open_app","args":{"name":"Watchman Browser"}}',
      '{"tool":"computer_close_app","args":{"name":"Google Chrome","window_only":true}}',
      '{"tool":"computer_open_url","args":{"site":"youtube","query":"BTC analysis","play":true,"browser":"Watchman Browser"}}',
      '{"tool":"computer_web_action","args":{"action":"play_video","index":2}}',
      '{"tool":"computer_web_action","args":{"action":"read_comments","limit":6}}',
      '{"tool":"computer_web_action","args":{"action":"comment","text":"Great breakdown!","submit":true}}',
      '{"tool":"computer_web_action","args":{"action":"player_control","command":"pause"}}',
      '{"tool":"watchman_browser_open","args":{"site":"google","query":"BTC price today"}}',
      '{"tool":"watchman_browser_read","args":{}}',
      '{"tool":"watchman_browser_act","args":{"action":"click","text":"Sign in"}}',
      '{"tool":"watchman_browser_tabs","args":{}}',
      '{"tool":"watchman_operator","args":{"action":"chat.switch_model","input":{"model":"codex","account":"<optional>"}}}',
      '{"tool":"watchman_operator","args":{"action":"chat.list_accounts","input":{"provider":"codex"}}}',
      '{"tool":"watchman_operator","args":{"action":"app.state","input":{}}}',
      '{"tool":"watchman_operator","args":{"action":"app.navigate","input":{"surface":"memory"}}}',
      '{"tool":"watchman_operator","args":{"action":"app.navigate","input":{"surface":"settings","section":"voice"}}}',
      '{"tool":"watchman_operator","args":{"action":"sessions.list","input":{"project":"inveda"}}}',
      '{"tool":"watchman_operator","args":{"action":"sessions.open","input":{"project":"inveda","which":"latest"}}}',
      '{"tool":"watchman_operator","args":{"action":"notes.open","input":{"query":"Sprint Plan"}}}',
      '{"tool":"watchman_operator","args":{"action":"notes.create_explainer","input":{"title":"System Architecture"}}}',
      '{"tool":"watchman_operator","args":{"action":"notes.surgical_edit","input":{"id":"<noteId>","instruction":"Update only the Auth section to mention refresh rotation"}}}',
      '{"tool":"computer_visual_find","args":{"query":"Post"}}',
      '{"tool":"computer_visual_track","args":{"query":"Play","frames":2,"interval_ms":180}}',
      '{"tool":"computer_visual_click","args":{"query":"Post","smooth":true}}',
      '{"tool":"computer_social_post","args":{"platform":"x","text":"<REQUIRED non-empty drafted post caption — gather context/memory first and write a real post with #hashtags, NEVER leave text blank!>","image_path":"Desktop/chart.png","browser":"Brave Browser"}}',
      '{"tool":"computer_clipboard_set","args":{"text":"<text to copy>"}}',
      '{"tool":"computer_file_open","args":{"path":"Documents/proposal.pdf"}}',
      '{"tool":"computer_file_write","args":{"path":"Desktop/summary.md","content":"# Summary\\n..."}}',
      '{"tool":"computer_file_organize","args":{"mode":"sort_by_type","folder":"Downloads","copy":false,"snapshot":true,"open_folder":false,"dry_run":false}}',
      '{"tool":"computer_file_organize","args":{"mode":"sort_by_date","folder":"Downloads","date_granularity":"month","copy":true,"snapshot":true,"open_folder":true}}',
      '{"tool":"computer_action","args":{"tool":"paste_text","arguments":{"text":"Hello"}}}',
      '{"tool":"computer_window","args":{"action":"tile_left","app":"Google Chrome","behind_app":"Calendar"}}',
      '{"tool":"computer_undo","args":{"steps":1}}',
      '{"tool":"computer_stop","args":{}}',
      '{"tool":"record_mistake","args":{"topic":"paint job","mistake":"What went wrong","avoid_rule":"Never do X again","correct_behavior":"Do Y instead"}}',
      '{"tool":"record_lesson","args":{"topic":"paint job","lesson":"Learned workflow or owner preference","do_rule":"Always do X when Y"}}',
      '{"tool":"record_todo","args":{"topic":"launch","title":"Call Raj about launch","due_iso":"2026-12-15T16:00:00Z","remind_minutes_before":15,"add_to_calendar":true}}',
      "```",
      "SELF-IMPROVEMENT & REVERSAL RULES (TOPIC-INDEXED): Whenever the user corrects you or says you made a mistake, immediately record it via `record_mistake` with a clear `topic` (e.g. `\"paint job\"`, `\"social post\"`, `\"email\"`) so Watchman indexes it under that topic and AUTOMATICALLY pushes the mistake & fix back into your prompt next time the user asks for that topic. Whenever you learn a new preference or how the user wants a task done, save it via `record_lesson` with its `topic`. Whenever the user says they will do something at a future time or asks to remember a task, save it via `record_todo` (with `topic` + `due_iso` + `add_to_calendar: true` so Calendar reminds them before the time). Whenever the user says undo, revert, close, put back, or reinstate, call `computer_undo`.",
    ].join("\n"),
  );
  sections.push("</watchman_live_personal_data>");
  return {
    block: sections.join("\n\n"),
    researchRows,
    liveWeather,
  };
}

export async function fetchPersonalContextBlock(
  message: string,
  signal?: AbortSignal,
  deps: PersonalContextDeps = {},
): Promise<string> {
  const res = await fetchPersonalContextWithData(message, signal, deps);
  return res.block;
}

const WATCHMAN_LIVE_TOOL_FENCE_RE = /```watchman_tool[ \t]*\r?\n([\s\S]*?)```/gi;
const ALLOWED_LIVE_TOOLS = new Set<WatchmanLiveToolCall["tool"]>([
  "get_weather",
  "market_quote",
  "search_news",
  "web_search",
  "check_calendar",
  "check_inbox",
  "coding_status",
  "coding_read_session",
  "models_list",
  "notes_list",
  "notes_read",
  "worktrees_list",
  "folders_list",
  "computer_list_apps",
  "computer_windows",
  "computer_ui_tree",
  "computer_clipboard_get",
  "computer_file_list",
  "computer_file_read",
  "computer_routine_match",
  "agent_memory_list",
  "app_errors",
  "email_access_check",
  "inbrowse_capabilities",
  "inbrowse_fetch",
  "inbrowse_extract",
  "inbrowse_dork_search",
  "inbrowse_scrape_emails",
  "inbrowse_tool",
  "outreach_status",
  "get_joke",
  "query_ai_kb",
]);

/** True while a streamed reply may still be opening a ```watchman_tool``` request block. */
export function mayBeWatchmanToolCall(streamed: string): boolean {
  const t = streamed.trimStart();
  if (!t) return true;
  if ("```watchman_tool".startsWith(t.toLowerCase())) return true;
  return /^```watchman_tool\b/i.test(t);
}

/** Extract on-demand read/lookup ```watchman_tool``` calls emitted by any Chat model. */
export function extractWatchmanLiveToolCalls(reply: string): {
  calls: WatchmanLiveToolCall[];
  cleanText: string;
} {
  const calls: WatchmanLiveToolCall[] = [];
  const cleanText = reply
    .replace(WATCHMAN_LIVE_TOOL_FENCE_RE, (_full, body: string) => {
      for (const rawLine of body.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;
        try {
          const parsed = JSON.parse(line) as { tool?: unknown; args?: unknown } & Record<string, unknown>;
          const toolName = String(parsed.tool ?? "").trim() as WatchmanLiveToolCall["tool"];
          if (!ALLOWED_LIVE_TOOLS.has(toolName)) continue;
          const nested =
            parsed.args && typeof parsed.args === "object" && !Array.isArray(parsed.args)
              ? (parsed.args as Record<string, unknown>)
              : undefined;
          const flat: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(parsed)) {
            if (k !== "tool" && k !== "args") flat[k] = v;
          }
          calls.push({ tool: toolName, args: nested ?? flat });
        } catch {
          // Skip malformed tool line
        }
      }
      return "";
    })
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { calls: calls.slice(0, 4), cleanText };
}

/** Execute on-demand ```watchman_tool``` read calls locally over HTTP and format results for the follow-up turn. */
export async function runWatchmanLiveToolCalls(
  calls: readonly WatchmanLiveToolCall[],
  opts: {
    signal?: AbortSignal;
    onTool?: (name: string) => void;
    deps?: PersonalContextDeps;
  } = {},
): Promise<WatchmanLiveToolRunResult> {
  const executed: string[] = [];
  const failed: { tool: string; error: string }[] = [];
  const blocks: string[] = [];
  const researchRows: ResearchRowItem[] = [];
  let liveWeather: LiveSystemWeather | null = null;

  for (const call of calls) {
    opts.signal?.throwIfAborted();
    const label = `watchman_tool.${call.tool}`;
    opts.onTool?.(label);
    try {
      if (call.tool === "get_weather") {
        const location = typeof call.args.location === "string" ? call.args.location.trim() : undefined;
        const w = opts.deps?.fetchWeather
          ? await opts.deps.fetchWeather(location, opts.signal)
          : await fetchLiveSystemContext(opts.signal, location).then((r) => (r.ok ? r.data.weather : null));
        if (w && (w.temp_c || w.condition)) {
          liveWeather = w;
          blocks.push(formatLiveWeatherBlock(w));
        } else {
          blocks.push(`Live Weather (${location || "current location"}): no data returned.`);
        }
      } else if (call.tool === "market_quote" || call.tool === "search_news") {
        const query = String(call.args.query ?? call.args.symbol ?? "").trim();
        if (!query) throw new Error(`${call.tool} requires query or symbol`);
        const symbol = typeof call.args.symbol === "string" ? call.args.symbol.trim() : undefined;
        const category =
          typeof call.args.category === "string" && call.args.category.trim()
            ? call.args.category.trim()
            : call.tool === "search_news"
              ? "news_brief"
              : "auto";
        const rows = opts.deps?.fetchResearch
          ? await opts.deps.fetchResearch(query, opts.signal)
          : await engineJson("/v1/memory/research/context", {
              json: {
                category,
                query,
                ...(symbol ? { symbol } : {}),
                window: typeof call.args.window === "string" ? call.args.window : "24h",
                limit: 6,
                budget_ms: 8_000,
              },
              signal: opts.signal,
              timeoutMs: 14_000,
            }).then((raw) => {
              const r = raw as { rows?: unknown; items?: unknown };
              const list = r?.rows ?? r?.items;
              return Array.isArray(list) ? (list as ResearchRowItem[]) : [];
            });
        researchRows.push(...rows);
        if (rows.length > 0) {
          const lines = rows.slice(0, 6).map((row) => {
            const src = row.source ? `[${row.source}] ` : "";
            const url = row.url ? ` (${row.url})` : "";
            const m = (row.metrics ?? {}) as Record<string, unknown>;
            const whatMeans = typeof m.what_it_means_for_you === "string" && m.what_it_means_for_you.trim()
              ? ` | Impact: ${sanitizeResearchText(m.what_it_means_for_you).slice(0, 180)}`
              : "";
            const whyHap = typeof m.why_it_happened === "string" && m.why_it_happened.trim()
              ? ` | Why: ${sanitizeResearchText(m.why_it_happened).slice(0, 180)}`
              : "";
            const sum = row.summary ? ` — ${sanitizeResearchText(row.summary).slice(0, 260)}` : "";
            return `- ${src}${sanitizeResearchText(row.title || query)}${sum}${whyHap}${whatMeans}${url}`;
          });
          blocks.push(
            `${call.tool === "market_quote" ? "Live Market Data (Inveda / Yahoo Finance)" : "Live News (Inveda)"} for "${query}":\n${lines.join("\n")}`,
          );
        } else {
          blocks.push(`No live results found for "${query}".`);
        }
      } else if (call.tool === "web_search") {
        const query = String(call.args.query ?? "").trim();
        if (!query) throw new Error("web_search requires query");
        const rows = opts.deps?.fetchResearch
          ? await opts.deps.fetchResearch(query, opts.signal)
          : await fetchQuickResearch(query, opts.signal);
        researchRows.push(...rows);
        const lines = rows.slice(0, 6).map((row) => {
          const url = row.url ? ` (${row.url})` : "";
          const sum = row.summary ? ` — ${sanitizeResearchText(row.summary).slice(0, 260)}` : "";
          return `- ${sanitizeResearchText(row.title || query)}${sum}${url}`;
        });
        blocks.push(
          lines.length > 0
            ? `Web Search Results for "${query}":\n${lines.join("\n")}`
            : `Web Search for "${query}": 0 results found.`,
        );
      } else if (call.tool === "check_calendar") {
        const days = typeof call.args.days === "number" ? Math.max(1, Math.min(30, call.args.days)) : 7;
        const events = await (opts.deps?.fetchCalendar ?? fetchSystemCalendarEvents)(days);
        const lines = events.slice(0, 12).map((ev) => {
          const loc = ev.location ? ` @ ${ev.location}` : "";
          return `- [${ev.calendarName}] ${ev.startIso} -> ${ev.endIso} · ${ev.title}${loc}`;
        });
        blocks.push(
          lines.length > 0
            ? `Upcoming Calendar Events (next ${days} days):\n${lines.join("\n")}`
            : `Upcoming Calendar Events (next ${days} days): 0 events found.`,
        );
      } else if (call.tool === "check_inbox") {
        const channel = String(call.args.channel ?? "all").toLowerCase();
        const cards = await (opts.deps?.fetchFeed ?? fetchAllFeedCards)(opts.signal);
        const filtered =
          channel === "all"
            ? cards
            : cards.filter((c) => String(c.connector ?? "").toLowerCase().includes(channel));
        const lines = filtered.slice(0, 10).map((c) => {
          const when = formatWhen(c.timestamp ?? c.created_at_unix);
          return `- [${c.connector}${when ? ` · ${when}` : ""}] ${c.title}: ${(c.body || c.summary || "").replace(/\s+/g, " ").slice(0, 180)}`;
        });
        blocks.push(
          lines.length > 0
            ? `Recent Inbox / Activity (${channel}):\n${lines.join("\n")}`
            : `Recent Inbox / Activity (${channel}): 0 items found.`,
        );
      } else if (call.tool === "coding_status") {
        const snap = await buildLiveCodingSnapshot(opts.signal);
        blocks.push(snap?.text || "Active Coding Stations: none currently open.");
      } else if (call.tool === "coding_read_session") {
        const host = getCodingBridgeHost();
        const sid = String(call.args.session_id ?? call.args.sessionId ?? call.args.target ?? "").trim();
        if (!host || !sid) throw new Error("coding_read_session requires an open coding session id");
        const read = await host.readSession(sid, typeof call.args.limit === "number" ? call.args.limit : 6);
        if (!read) {
          blocks.push(`Coding Session "${sid}": not found.`);
        } else {
          const turnLines = read.turns.map((t) => `- ${t.role}: ${t.text}`);
          blocks.push(
            `Coding Session ${read.project} ("${read.title}", id=${read.id}, ${read.busy ? "BUSY" : "IDLE"}):\n${turnLines.join("\n") || "- (no turns yet)"}`,
          );
        }
      } else if (call.tool === "models_list") {
        const list = listModelsForUma();
        const lines = list.map((h) => {
          const ids = h.models.slice(0, 6).map((m) => m.id).join(", ");
          return `- ${h.harness} (${h.available ? "available" : "unavailable"}, default=${h.defaultModel || "auto"}): ${ids || "none"}`;
        });
        blocks.push(
          lines.length > 0
            ? `Available Watchman Providers & Models:\n${lines.join("\n")}`
            : "Available Watchman Providers & Models: none reported.",
        );
      } else if (call.tool === "notes_list") {
        const limit = typeof call.args.limit === "number" ? call.args.limit : 20;
        const query = typeof call.args.query === "string" ? call.args.query : "";
        const notes = await listNotesForUma(limit, query);
        const lines = notes.map((n) => {
          const tags = n.tags.length ? ` [${n.tags.join(", ")}]` : "";
          const prev = n.preview ? ` — ${n.preview.replace(/\s+/g, " ").slice(0, 140)}` : "";
          return `- (${n.id}) ${n.title}${tags}${prev}`;
        });
        blocks.push(
          lines.length > 0
            ? `Watchman Notes (${notes.length}):\n${lines.join("\n")}`
            : "Watchman Notes: 0 matching notes.",
        );
      } else if (call.tool === "notes_read") {
        const idOrTitle = String(call.args.id ?? call.args.title ?? call.args.query ?? "").trim();
        if (!idOrTitle) throw new Error("notes_read requires id or title");
        const note = await readNoteForUma(idOrTitle);
        if (!note) {
          blocks.push(`Watchman Note "${idOrTitle}": not found.`);
        } else {
          const tags = note.tags.length ? ` | tags: ${note.tags.join(", ")}` : "";
          blocks.push(`Watchman Note (${note.id}) — ${note.title}${tags}\n${note.body.slice(0, 4000)}`);
        }
      } else if (call.tool === "worktrees_list") {
        const proj = typeof call.args.cwd === "string" ? call.args.cwd : typeof call.args.project === "string" ? call.args.project : undefined;
        const res = await listWorktreesForUma(proj, opts.signal);
        if (!res) {
          blocks.push("Worktrees: project not found or worktree host unavailable.");
        } else {
          const lines = res.worktrees.map((w) => `- ${w.branch || "(detached)"} → ${w.path}${w.isMain ? " [main]" : ""}`);
          blocks.push(
            lines.length > 0
              ? `Git Worktrees for ${res.name} (${res.cwd}):\n${lines.join("\n")}`
              : `Git Worktrees for ${res.name}: none.`,
          );
        }
      } else if (call.tool === "folders_list") {
        const proj = typeof call.args.cwd === "string" ? call.args.cwd : typeof call.args.project === "string" ? call.args.project : undefined;
        const res = await listFoldersForUma(proj, opts.signal);
        if (!res) {
          blocks.push("Session Folders: project not found or folders host unavailable.");
        } else {
          const lines = res.folders.map((f) => `- (${f.id}) ${f.name} · ${f.sessionIds.length} session(s)`);
          blocks.push(
            lines.length > 0
              ? `Session Folders for ${res.name}:\n${lines.join("\n")}`
              : `Session Folders for ${res.name}: none yet.`,
          );
        }
      } else if (call.tool === "computer_list_apps") {
        const res = await callIncuTool("list_apps", {
          ...(typeof call.args.query === "string" ? { query: call.args.query } : {}),
          ...(typeof call.args.limit === "number" ? { limit: call.args.limit } : {}),
        });
        if (!res.ok) throw new Error(res.text);
        blocks.push(`Installed System Apps (Incu):\n${res.text.slice(0, 3000)}`);
      } else if (call.tool === "computer_windows") {
        const res = await callIncuTool("list_windows", {});
        if (!res.ok) throw new Error(res.text);
        blocks.push(`Open Desktop Windows (Incu):\n${res.text.slice(0, 3000)}`);
      } else if (call.tool === "computer_ui_tree") {
        const res = await callIncuTool("ui_tree", {
          ...(typeof call.args.window === "string" ? { window: call.args.window } : {}),
          ...(typeof call.args.depth === "number" ? { depth: call.args.depth } : { depth: 8 }),
        });
        if (!res.ok) throw new Error(res.text);
        blocks.push(`Desktop UI Tree (Incu):\n${res.text.slice(0, 4000)}`);
      } else if (call.tool === "computer_clipboard_get") {
        const res = await callIncuTool("clipboard_get", {});
        if (!res.ok) throw new Error(res.text);
        blocks.push(`System Clipboard (Incu):\n${res.text.slice(0, 3000)}`);
      } else if (call.tool === "computer_file_list") {
        const path = String(call.args.path ?? "Downloads").trim();
        const res = await callIncuTool("file_list", {
          path,
          ...(typeof call.args.limit === "number" ? { limit: call.args.limit } : {}),
        });
        if (!res.ok) throw new Error(res.text);
        blocks.push(`Folder Contents (${path}):\n${res.text.slice(0, 3500)}`);
      } else if (call.tool === "computer_file_read") {
        const path = String(call.args.path ?? "").trim();
        if (!path) throw new Error("computer_file_read requires path");
        const res = await callIncuTool("file_read", {
          path,
          ...(typeof call.args.max_chars === "number" ? { max_chars: call.args.max_chars } : {}),
        });
        if (!res.ok) throw new Error(res.text);
        blocks.push(`File Content (${path}):\n${res.text.slice(0, 4000)}`);
      } else if (call.tool === "computer_routine_match") {
        const phrase = String(call.args.phrase ?? "").trim();
        if (!phrase) throw new Error("computer_routine_match requires phrase");
        const res = await callIncuTool("routine_match", { phrase });
        if (!res.ok) throw new Error(res.text);
        blocks.push(`Matching Desktop Routine:\n${res.text.slice(0, 2000)}`);
      } else if (call.tool === "app_errors") {
        const limit = typeof call.args.limit === "number" && Number.isFinite(call.args.limit) ? call.args.limit : 15;
        const snap = listAppErrorsViaOperator(limit);
        if (snap.errors.length === 0) {
          blocks.push(`Watchman Common Error Log: ${snap.detail}`);
        } else {
          const lines = snap.errors.map((e) => {
            const stateTag = e.active ? "active" : "resolved";
            const cnt = e.count > 1 ? ` ×${e.count}` : "";
            const det = e.detail ? ` | detail: ${e.detail.replace(/\s+/g, " ").slice(0, 220)}` : "";
            return `- [${stateTag}${cnt}] ${e.key} — ${e.title}: ${e.say}${det}`;
          });
          blocks.push(
            `Watchman Common Error Log (${snap.count} recent, ${snap.activeCount} active${snap.offline ? ", OFFLINE" : ""}):\n${lines.join("\n")}`,
          );
        }
      } else if (call.tool === "email_access_check") {
        const res = await fetchEmailAccessCheck(opts.signal);
        if (!res.ok) throw new Error(res.error);
        const e = res.data;
        blocks.push(
          `Email Agent Access Check:\n- Account: ${e.account ?? "(none)"}\n- Can read: ${e.can_read} (${e.read_routes.join(", ") || "none"})\n- Can draft: ${e.can_draft}\n- Can send: ${e.can_send} (active route: ${e.active_send_route ?? "none"}; routes: ${e.send_routes.join(", ") || "none"})${e.next_step ? `\n- Next step: ${e.next_step}` : ""}`,
        );
      } else if (call.tool === "inbrowse_capabilities") {
        const res = await fetchInbrowseCapabilities(opts.signal);
        if (!res.ok) throw new Error(res.error);
        const c = res.data;
        blocks.push(
          `Inbrowse Headless Browser (${c.origin}): running=${c.running}, stealth_fetch=${c.supports_stealth_fetch}, social_search=${c.supports_social_search}, document_extract=${c.supports_document_extract}, ocr=${c.supports_ocr}, media=${c.supports_media_extract}, cookies=${c.supports_cookies}\nTools (${c.tools.length}): ${c.tools.join(", ")}${c.error ? `\nError: ${c.error}` : ""}`,
        );
      } else if (call.tool === "inbrowse_fetch") {
        const url = String(call.args.url ?? "").trim();
        if (!url) throw new Error("inbrowse_fetch requires url");
        const maxChars = typeof call.args.max_chars === "number" ? call.args.max_chars : 8000;
        const res = await inbrowseFetchPage(url, maxChars, opts.signal);
        if (!res.ok) throw new Error(res.error);
        const p = res.data;
        blocks.push(
          `Inbrowse Page (${p.url}${p.via_inbrowse ? ", stealth V8" : ", HTTP fallback"}${p.captcha_detected ? ", CAPTCHA DETECTED" : ""}):\nTitle: ${p.title}\nLinks (${p.links.length}): ${p.links.slice(0, 15).join(", ")}\nContent:\n${p.content.slice(0, 4500)}`,
        );
      } else if (call.tool === "inbrowse_extract") {
        const kind = String(call.args.kind ?? "document").trim();
        const target = String(call.args.target ?? call.args.url ?? "").trim();
        if (!target) throw new Error("inbrowse_extract requires target");
        const res = await inbrowseExtractResource(kind, target, opts.signal);
        if (!res.ok) throw new Error(res.error);
        blocks.push(`Inbrowse Extract (${kind} · ${target}):\n${JSON.stringify(res.data).slice(0, 4500)}`);
      } else if (call.tool === "inbrowse_dork_search") {
        const query = String(call.args.query ?? "").trim();
        if (!query) throw new Error("inbrowse_dork_search requires query");
        const limit = typeof call.args.limit === "number" ? call.args.limit : 15;
        const res = await inbrowseDorkSearch(query, limit, opts.signal);
        if (!res.ok) throw new Error(res.error);
        const s = res.data;
        const lines = s.hits.map(
          (h, i) =>
            `${i + 1}. [${h.kind}] ${h.inferred_name ?? h.title}${h.inferred_role ? ` — ${h.inferred_role}` : ""}${h.inferred_company ? ` @ ${h.inferred_company}` : ""} | ${h.url}`,
        );
        blocks.push(
          `Inbrowse Dork Search ("${s.query}", engine=${s.engine_used}, via_inbrowse=${s.via_inbrowse}${s.captcha_blocked ? ", CAPTCHA BLOCKED" : ""}):\n${lines.length ? lines.join("\n") : "No hits."}${s.warnings.length ? `\nWarnings: ${s.warnings.join(" | ")}` : ""}`,
        );
      } else if (call.tool === "inbrowse_scrape_emails") {
        const url = String(call.args.url ?? call.args.domain ?? "").trim();
        if (!url) throw new Error("inbrowse_scrape_emails requires url or domain");
        const personName = typeof call.args.person_name === "string" ? call.args.person_name : undefined;
        const res = await inbrowseScrapeCompanyEmails(url, personName, opts.signal);
        if (!res.ok) throw new Error(res.error);
        const sc = res.data;
        const emailLines = sc.emails.map((e) => `${e.email} [${e.confidence}${e.pattern ? `, ${e.pattern}` : ""}]`);
        blocks.push(
          `Company Website Scrape (${sc.domain}, org=${sc.org_name ?? "unknown"}, via_inbrowse=${sc.via_inbrowse}, MX=${sc.has_mx_record ?? "unknown"}${sc.mx_provider ? `/${sc.mx_provider}` : ""}, pattern=${sc.detected_pattern ?? "none"}):\n- Emails: ${emailLines.join(", ") || "none"}\n- LinkedIn: ${sc.linkedin_urls.join(", ") || "none"}\n- X handles: ${sc.x_handles.map((h) => `@${h}`).join(", ") || "none"}\n- GitHub: ${sc.github_urls.join(", ") || "none"}\n- Pages crawled: ${sc.pages_crawled.join(", ")}`,
        );
      } else if (call.tool === "inbrowse_tool") {
        const toolName = String(call.args.tool_name ?? call.args.name ?? "").trim();
        if (!toolName) throw new Error("inbrowse_tool requires tool_name");
        const toolArgs =
          call.args.args && typeof call.args.args === "object"
            ? (call.args.args as Record<string, unknown>)
            : {};
        const res = await inbrowseCallTool(toolName, toolArgs, opts.signal);
        if (!res.ok) throw new Error(res.error);
        blocks.push(`Inbrowse Tool (${toolName}):\n${JSON.stringify(res.data).slice(0, 4500)}`);
      } else if (call.tool === "outreach_status") {
        const res = await fetchOutreachStatus(opts.signal);
        if (!res.ok) throw new Error(res.error);
        blocks.push(`Multi-Channel Outreach Status:\n${JSON.stringify(res.data).slice(0, 4500)}`);
      } else if (call.tool === "agent_memory_list") {
        const summary = await listUmaAgentMemory(opts.signal);
        blocks.push(summary);
      } else if (call.tool === "get_joke") {
        const seed = typeof call.args.seed === "string" ? call.args.seed : String(Date.now());
        const res = await fetchAiKbJoke(seed, opts.signal);
        if (res.ok && res.data?.example_reply?.trim()) {
          blocks.push(`JokeGPT Local Knowledge Base:\n- "${res.data.example_reply.trim()}"`);
        } else {
          blocks.push("JokeGPT Local Knowledge Base: no joke returned.");
        }
      } else if (call.tool === "query_ai_kb") {
        const query = String(call.args.query ?? call.args.message ?? "").trim();
        if (!query) throw new Error("query_ai_kb requires query");
        const topic = typeof call.args.topic === "string" && call.args.topic.trim() ? call.args.topic.trim() : undefined;
        const res = await queryAiKb(query, {
          topic,
          top_k: 4,
          use_haru: true,
          live_chat: true,
          signal: opts.signal,
        });
        if (res.ok && res.data.prompt_block.trim()) {
          blocks.push(res.data.prompt_block.trim());
        } else {
          blocks.push(`Local AI Knowledge Base: no matching cards for "${query}".`);
        }
      }
      executed.push(label);
    } catch (reason) {
      if (opts.signal?.aborted) throw reason;
      const msg = reason instanceof Error ? reason.message : String(reason);
      appLog("chat.watchman_live_tool_error", `${label}: ${msg}`);
      failed.push({ tool: label, error: msg });
      blocks.push(`${label} failed: ${msg}`);
    }
  }

  const toolResultsBlock = blocks.length
    ? [
        "<watchman_tool_results>",
        "Watchman executed your requested live tools locally. Answer the user's question directly and conversationally from these exact results (do NOT emit another watchman_tool block):",
        ...blocks,
        "</watchman_tool_results>",
      ].join("\n\n")
    : "";

  return { toolResultsBlock, liveWeather, researchRows, executed, failed };
}

const WATCHMAN_FENCE_RE = /```watchman[ \t]*\r?\n([\s\S]*?)```/gi;
const ALLOWED_ACTIONS = new Set<WatchmanActionCall["tool"]>([
  "draft_reply",
  "email_cleanup",
  "sync_inbox",
  "create_calendar_event",
  "track_interest",
  "remove_interest",
  "deep_research",
  "set_relationship",
  "save_dna_field",
  "coding_status",
  "coding_read_session",
  "coding_send",
  "coding_draft",
  "sessions_start",
  "notes_write",
  "worktrees_create",
  "folders_move",
  "computer_open_app",
  "computer_close_app",
  "computer_open_url",
  "computer_web_action",
  "watchman_browser_open",
  "watchman_browser_read",
  "watchman_browser_act",
  "watchman_browser_tabs",
  "watchman_operator",
  "computer_visual_find",
  "computer_visual_track",
  "computer_visual_click",
  "computer_clipboard_set",
  "computer_file_open",
  "computer_file_write",
  "computer_file_organize",
  "computer_action",
  "computer_social_post",
  "computer_window",
  "computer_undo",
  "computer_stop",
  "record_mistake",
  "record_lesson",
  "record_todo",
  "outreach_prospect",
  "outreach_enrich",
  "outreach_draft",
  "outreach_config",
  "outreach_suppress",
]);

function parseActionObj(raw: unknown): WatchmanActionCall | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const name = (typeof rec.tool === "string" ? rec.tool : typeof rec.name === "string" ? rec.name : "").trim();
  if (!ALLOWED_ACTIONS.has(name as WatchmanActionCall["tool"])) return null;
  const rawArgs = rec.args ?? rec.arguments ?? {};
  const args =
    rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
      ? (rawArgs as Record<string, unknown>)
      : {};
  return { tool: name as WatchmanActionCall["tool"], args };
}

export function extractWatchmanActionCalls(reply: string): {
  calls: WatchmanActionCall[];
  cleanText: string;
} {
  const calls: WatchmanActionCall[] = [];
  const cleanText = reply
    .replace(WATCHMAN_FENCE_RE, (_match, body: string) => {
      for (const line of body.trim().split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const parsed = parseActionObj(JSON.parse(trimmed));
          if (parsed && calls.length < 8) calls.push(parsed);
        } catch {
          // Ignore malformed lines.
        }
      }
      return "";
    })
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { calls, cleanText };
}

export async function runWatchmanActionCalls(
  calls: readonly WatchmanActionCall[],
  opts: {
    signal?: AbortSignal;
    onTool?: (name: string) => void;
  } = {},
): Promise<WatchmanActionResult> {
  const executed: string[] = [];
  const failed: { tool: string; error: string }[] = [];
  const details: string[] = [];
  for (const call of calls) {
    opts.signal?.throwIfAborted();
    const label = `watchman.${call.tool}`;
    opts.onTool?.(label);
    try {
      if (call.tool === "sync_inbox") {
        const res = await triggerWatchCollect({}, opts.signal);
        if (!res.ok) throw new Error(res.error);
      } else if (call.tool === "draft_reply") {
        const platformRaw = String(call.args.platform ?? "email").toLowerCase();
        const platform = (
          ["x", "whatsapp", "email", "linkedin", "reddit", "github", "telegram"].includes(platformRaw)
            ? platformRaw
            : "email"
        ) as "x" | "whatsapp" | "email" | "linkedin" | "reddit" | "github" | "telegram";
        const res = await draftSocialAction(
          {
            platform,
            owner_prompt: String(call.args.owner_prompt ?? call.args.draft_text ?? ""),
            target: typeof call.args.target === "string" ? call.args.target : undefined,
            subject: typeof call.args.subject === "string" ? call.args.subject : undefined,
            contact_name: typeof call.args.contact_name === "string" ? call.args.contact_name : undefined,
            draft_text: typeof call.args.draft_text === "string" ? call.args.draft_text : undefined,
            is_reply: call.args.is_reply === true,
          },
          opts.signal,
        );
        if (!res.ok) throw new Error(res.error);
      } else if (call.tool === "email_cleanup") {
        const res = await inagentHttp("POST", "/v1/personal/email/cleanup", call.args, opts.signal);
        if (!res.ok) throw new Error(`email_cleanup HTTP ${res.status}: ${res.error.slice(0, 160)}`);
      } else if (call.tool === "create_calendar_event") {
        await invoke("calendar_create_event", {
          title: String(call.args.title ?? "Event"),
          startIso: String(call.args.start_iso ?? call.args.startIso ?? ""),
          endIso: String(call.args.end_iso ?? call.args.endIso ?? ""),
          calendarName: typeof call.args.calendar_name === "string" ? call.args.calendar_name : undefined,
          location: typeof call.args.location === "string" ? call.args.location : undefined,
          notes: typeof call.args.notes === "string" ? call.args.notes : undefined,
        });
      } else if (call.tool === "track_interest") {
        const name = String(call.args.name ?? "").trim();
        if (!name) throw new Error("track_interest requires a non-empty name");
        const id =
          typeof call.args.id === "string" && call.args.id.trim()
            ? call.args.id.trim()
            : slugInterestId(name);
        await engineJson(`/v1/memory/dna/entry/dna_interests_holdings/${encodeURIComponent(id)}`, {
          method: "PUT",
          json: {
            id,
            kind: typeof call.args.kind === "string" && call.args.kind.trim() ? call.args.kind.trim() : "topic",
            symbol: typeof call.args.symbol === "string" ? call.args.symbol.trim() : "",
            name,
            status: typeof call.args.status === "string" && call.args.status.trim() ? call.args.status.trim() : "watching",
            watch_rules: {
              breaking_news_alerts: call.args.breaking_news_alerts !== false,
            },
            notify_channels: ["chat"],
            cooldown_minutes: 60,
            source: "assistant_chat",
            locked_by_owner: false,
          },
          signal: opts.signal,
          timeoutMs: 6_000,
        });
      } else if (call.tool === "remove_interest") {
        const rawId = String(call.args.id ?? call.args.name ?? "").trim();
        if (!rawId) throw new Error("remove_interest requires id or name");
        const id = rawId.startsWith("interest:") ? rawId : slugInterestId(rawId);
        await engineJson(`/v1/memory/dna/entry/dna_interests_holdings/${encodeURIComponent(id)}`, {
          method: "DELETE",
          signal: opts.signal,
          timeoutMs: 6_000,
        });
      } else if (call.tool === "deep_research") {
        const query = String(call.args.query ?? "").trim();
        if (!query) throw new Error("deep_research requires query");
        const source = typeof call.args.source === "string" ? call.args.source.trim().toLowerCase() : "auto";
        const limit = typeof call.args.limit === "number" ? call.args.limit : 8;
        if (!source || source === "auto" || source === "inveda") {
          await engineJson("/v1/memory/research/context", {
            json: {
              category: typeof call.args.category === "string" ? call.args.category : "auto",
              query,
              window: typeof call.args.window === "string" ? call.args.window : "24h",
              limit,
              budget_ms: 8_000,
            },
            signal: opts.signal,
            timeoutMs: 15_000,
          });
        } else {
          await engineJson("/v1/memory/research", {
            json: {
              source,
              query,
              limit,
              days: typeof call.args.days === "number" ? call.args.days : 30,
            },
            signal: opts.signal,
            timeoutMs: 15_000,
          });
        }
      } else if (call.tool === "coding_status") {
        await buildLiveCodingSnapshot(opts.signal);
      } else if (call.tool === "coding_read_session") {
        const host = getCodingBridgeHost();
        const sid = String(call.args.session_id ?? call.args.sessionId ?? call.args.target ?? "").trim();
        if (!host || !sid) throw new Error("coding_read_session requires an open coding session id");
        const read = await host.readSession(sid, typeof call.args.limit === "number" ? call.args.limit : 6);
        if (!read) throw new Error(`coding session '${sid}' not found`);
      } else if (call.tool === "coding_send" || call.tool === "coding_draft") {
        const prompt = String(call.args.prompt ?? call.args.text ?? call.args.message ?? "").trim();
        const res = await dispatchCodingMessageFromUma({
          target: typeof call.args.session_id === "string"
            ? call.args.session_id
            : typeof call.args.sessionId === "string"
              ? call.args.sessionId
              : typeof call.args.target === "string"
                ? call.args.target
                : undefined,
          project: typeof call.args.project === "string" ? call.args.project : undefined,
          prompt,
          forceDraft: call.tool === "coding_draft",
          signal: opts.signal,
        });
        if (!res.ok) throw new Error(res.detail);
      } else if (call.tool === "sessions_start") {
        const prompt = String(call.args.prompt ?? call.args.text ?? "").trim();
        const res = await startCodingSessionFromUma({
          project: typeof call.args.project === "string" ? call.args.project : undefined,
          cwd: typeof call.args.cwd === "string" ? call.args.cwd : undefined,
          prompt,
          harness: typeof call.args.harness === "string" ? call.args.harness : undefined,
          model: typeof call.args.model === "string" ? call.args.model : undefined,
          draft: call.args.draft === true,
          reveal: typeof call.args.reveal === "boolean" ? call.args.reveal : true,
          workspaceMode:
            call.args.workspace_mode === "worktree" || call.args.workspaceMode === "worktree"
              ? "worktree"
              : "current",
          worktreeCwd:
            typeof call.args.worktree_cwd === "string"
              ? call.args.worktree_cwd
              : typeof call.args.worktreeCwd === "string"
                ? call.args.worktreeCwd
                : undefined,
          worktreeBase:
            typeof call.args.worktree_base === "string"
              ? call.args.worktree_base
              : typeof call.args.worktreeBase === "string"
                ? call.args.worktreeBase
                : undefined,
          signal: opts.signal,
        });
        if (!res.ok) throw new Error(res.detail);
      } else if (call.tool === "notes_write") {
        const tags = Array.isArray(call.args.tags)
          ? call.args.tags.map((t) => String(t ?? "").trim()).filter(Boolean)
          : undefined;
        const noteId = typeof call.args.id === "string" ? call.args.id.trim() : undefined;
        const prevNote = noteId ? await readNoteForUma(noteId).catch(() => null) : null;
        const res = await writeNoteForUma({
          id: noteId,
          title: typeof call.args.title === "string" ? call.args.title : undefined,
          body: typeof call.args.body === "string" ? call.args.body : undefined,
          tags,
          project: typeof call.args.project === "string" ? call.args.project : undefined,
          signal: opts.signal,
        });
        if (!res.ok) throw new Error(res.detail);
        if (prevNote) {
          pushUmaReversal({
            kind: "note_write",
            label: `Edited note "${prevNote.title}"`,
            atMs: Date.now(),
            id: prevNote.id,
            previousTitle: prevNote.title,
            previousBody: prevNote.body,
            previousTags: prevNote.tags,
            restore: async () => {
              const r = await writeNoteForUma({
                id: prevNote.id,
                title: prevNote.title,
                body: prevNote.body,
                tags: prevNote.tags,
              });
              return { ok: r.ok, detail: r.detail };
            },
          });
        }
      } else if (call.tool === "worktrees_create") {
        const branch = String(call.args.branch ?? "").trim();
        const res = await createWorktreeForUma({
          project: typeof call.args.project === "string" ? call.args.project : undefined,
          cwd: typeof call.args.cwd === "string" ? call.args.cwd : undefined,
          branch,
          base: typeof call.args.base === "string" ? call.args.base : undefined,
          existing: call.args.existing === true,
          signal: opts.signal,
        });
        if (!res.ok) throw new Error(res.detail);
      } else if (call.tool === "folders_move") {
        const sessionId = String(call.args.session_id ?? call.args.sessionId ?? "").trim();
        const res = await moveSessionFolderForUma({
          project: typeof call.args.project === "string" ? call.args.project : undefined,
          cwd: typeof call.args.cwd === "string" ? call.args.cwd : undefined,
          sessionId,
          folderId:
            typeof call.args.folder_id === "string"
              ? call.args.folder_id
              : typeof call.args.folderId === "string"
                ? call.args.folderId
                : undefined,
          newFolderName:
            typeof call.args.new_folder_name === "string"
              ? call.args.new_folder_name
              : typeof call.args.newFolderName === "string"
                ? call.args.newFolderName
                : undefined,
          signal: opts.signal,
        });
        if (!res.ok) throw new Error(res.detail);
      } else if (call.tool === "computer_open_app") {
        const name = String(call.args.name ?? call.args.app ?? "").trim();
        if (!name) throw new Error("computer_open_app requires name");
        const res = await callIncuReversible("open_app", {
          name,
          ...(typeof call.args.wait_ms === "number" ? { wait_ms: call.args.wait_ms } : {}),
        });
        if (!res.ok) throw new Error(res.text);
      } else if (call.tool === "computer_close_app") {
        const name = String(call.args.name ?? call.args.app ?? "").trim();
        const windowOnly = call.args.window_only === true || call.args.windowOnly === true;
        const all = call.args.all === true;
        const force = call.args.force === true;
        if (windowOnly) {
          const res = await callIncuTool("close_window", {
            ...(name ? { app: name } : {}),
            ...(all ? { all: true } : {}),
          });
          if (!res.ok) throw new Error(res.text);
        } else {
          if (!name) throw new Error("computer_close_app requires name");
          const res = await callIncuTool("quit_app", {
            name,
            ...(force ? { force: true } : {}),
          });
          if (!res.ok) throw new Error(res.text);
        }
      } else if (call.tool === "computer_open_url") {
        const res = await callIncuReversible("open_url", {
          ...(typeof call.args.url === "string" ? { url: call.args.url } : {}),
          ...(typeof call.args.site === "string" ? { site: call.args.site } : {}),
          ...(typeof call.args.query === "string" ? { query: call.args.query } : {}),
          ...(typeof call.args.browser === "string" ? { browser: call.args.browser } : {}),
          ...(typeof call.args.new_window === "boolean" ? { new_window: call.args.new_window } : {}),
          ...(typeof call.args.play === "boolean" ? { play: call.args.play } : {}),
          ...(typeof call.args.index === "number" ? { index: call.args.index } : {}),
        });
        if (!res.ok) throw new Error(res.text);
      } else if (call.tool === "computer_web_action") {
        const res = await callIncuTool("web_action", call.args);
        if (!res.ok) throw new Error(res.text);
      } else if (call.tool === "watchman_browser_open") {
        const res = await callIncuReversible("watchman_browser_open", call.args);
        if (!res.ok) throw new Error(res.text);
      } else if (call.tool === "watchman_browser_read") {
        const res = await callIncuTool("watchman_browser_read", call.args);
        if (!res.ok) throw new Error(res.text);
      } else if (call.tool === "watchman_browser_act") {
        const res = await callIncuTool("watchman_browser_act", call.args);
        if (!res.ok) throw new Error(res.text);
      } else if (call.tool === "watchman_browser_tabs") {
        const res = await callIncuTool("watchman_browser_tabs", call.args);
        if (!res.ok) throw new Error(res.text);
      } else if (call.tool === "watchman_operator") {
        const res = await callIncuTool("watchman_operator", call.args);
        if (!res.ok) throw new Error(res.text);
        try {
          const parsed = JSON.parse(res.text) as { detail?: unknown; needsAccountChoice?: unknown };
          if (typeof parsed.detail === "string" && parsed.detail.trim()) {
            if (parsed.needsAccountChoice === true || String(call.args.action ?? "").startsWith("chat.")) {
              details.push(parsed.detail.trim());
            }
          }
        } catch {
          // Non-JSON text result
        }
      } else if (call.tool === "computer_visual_find") {
        const res = await callIncuTool("visual_find", call.args);
        if (!res.ok) throw new Error(res.text);
      } else if (call.tool === "computer_visual_track") {
        const res = await callIncuTool("visual_track", call.args);
        if (!res.ok) throw new Error(res.text);
      } else if (call.tool === "computer_visual_click") {
        const res = await callIncuReversible("visual_click", call.args);
        if (!res.ok) throw new Error(res.text);
      } else if (call.tool === "computer_clipboard_set") {
        const text = String(call.args.text ?? "");
        const res = await callIncuReversible("clipboard_set", { text });
        if (!res.ok) throw new Error(res.text);
      } else if (call.tool === "computer_file_open") {
        const path = String(call.args.path ?? "").trim();
        if (!path) throw new Error("computer_file_open requires path");
        const res = await callIncuReversible("file_open", {
          path,
          ...(typeof call.args.app === "string" ? { app: call.args.app } : {}),
        });
        if (!res.ok) throw new Error(res.text);
      } else if (call.tool === "computer_file_write") {
        const path = String(call.args.path ?? "").trim();
        if (!path) throw new Error("computer_file_write requires path");
        const content = String(call.args.content ?? "");
        const res = await callIncuReversible("file_write", {
          path,
          content,
          append: call.args.append === true,
        });
        if (!res.ok) throw new Error(res.text);
      } else if (call.tool === "computer_file_organize") {
        const rawMode = String(call.args.mode ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
        const modeMap: Record<string, string> = {
          "": "sort_by_type",
          by_type: "sort_by_type",
          type: "sort_by_type",
          type_wise: "sort_by_type",
          by_extension: "sort_by_type",
          auto: "sort_by_type",
          organize: "sort_by_type",
          by_date: "sort_by_date",
          date: "sort_by_date",
          date_wise: "sort_by_date",
          by_month: "sort_by_date",
          by_year: "sort_by_date",
          by_day: "sort_by_date",
        };
        const mode = modeMap[rawMode] ?? (rawMode || "sort_by_type");
        const folder =
          typeof call.args.folder === "string" && call.args.folder.trim()
            ? call.args.folder.trim()
            : typeof call.args.path === "string" && call.args.path.trim()
              ? call.args.path.trim()
              : mode === "sort_by_type" || mode === "sort_by_date" || mode === "snapshot" || mode === "restore_snapshot"
                ? "Downloads"
                : undefined;
        const res = await callIncuReversible("file_organize", {
          mode,
          ...(folder ? { folder } : {}),
          ...(typeof call.args.source === "string" ? { source: call.args.source } : {}),
          ...(typeof call.args.destination === "string" ? { destination: call.args.destination } : {}),
          ...(typeof call.args.copy === "boolean" ? { copy: call.args.copy } : {}),
          ...(typeof call.args.action === "string" ? { action: call.args.action } : {}),
          ...(typeof call.args.date_granularity === "string" ? { date_granularity: call.args.date_granularity } : {}),
          ...(typeof call.args.snapshot === "boolean" ? { snapshot: call.args.snapshot } : { snapshot: true }),
          ...(typeof call.args.snapshot_path === "string" ? { snapshot_path: call.args.snapshot_path } : {}),
          ...(typeof call.args.open_folder === "boolean" ? { open_folder: call.args.open_folder } : {}),
          dry_run: call.args.dry_run === true,
        });
        if (!res.ok) throw new Error(res.text);
      } else if (call.tool === "computer_action") {
        const rawTool = String(call.args.tool ?? call.args.action ?? "").trim();
        if (!rawTool) throw new Error("computer_action requires tool");
        const toolAliases: Record<string, string> = {
          hotkey: "key",
          press_key: "key",
          shortcut: "key",
          key_press: "key",
          type: "type_text",
          paste: "paste_text",
          find: "find_element",
          open_folder: "file_open",
          open_file: "file_open",
          new_note: "open_app",
          close_app: "quit_app",
          exit_app: "quit_app",
          kill_app: "quit_app",
          quit: "quit_app",
          close_tab: "close_window",
        };
        const incuTool = toolAliases[rawTool.toLowerCase()] ?? rawTool;
        const nestedArgs =
          call.args.arguments && typeof call.args.arguments === "object" && !Array.isArray(call.args.arguments)
            ? (call.args.arguments as Record<string, unknown>)
            : {};
        const flatArgs: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(call.args)) {
          if (k !== "tool" && k !== "action" && k !== "arguments") flatArgs[k] = v;
        }
        const incuArgs: Record<string, unknown> = { ...flatArgs, ...nestedArgs };
        if (rawTool.toLowerCase() === "new_note") {
          incuArgs.name = "Notes";
          incuArgs.new_note = true;
        }
        const res = await callIncuTool(incuTool, incuArgs);
        if (!res.ok) throw new Error(res.text);
      } else if (call.tool === "computer_social_post") {
        const caption = String(call.args.text ?? call.args.caption ?? call.args.body ?? call.args.content ?? "").trim();
        if (!caption) {
          throw new Error(
            "computer_social_post requires non-empty 'text' — write the full post caption from context before opening the composer",
          );
        }
        const res = await prepareSocialBrowserPost({
          platform: String(call.args.platform ?? "x"),
          text: caption,
          imagePath:
            typeof call.args.image_path === "string"
              ? call.args.image_path
              : typeof call.args.imagePath === "string"
                ? call.args.imagePath
                : undefined,
          browser: typeof call.args.browser === "string" ? call.args.browser : undefined,
        });
        if (!res.ok) throw new Error(res.detail);
      } else if (call.tool === "computer_window") {
        const action = String(call.args.action ?? "tile_left").trim();
        const app = String(call.args.app ?? call.args.name ?? "").trim();
        if (!app) throw new Error("computer_window requires app");
        const behindApp =
          typeof call.args.behind_app === "string"
            ? call.args.behind_app.trim()
            : typeof call.args.behindApp === "string"
              ? call.args.behindApp.trim()
              : undefined;
        computerUseVision.markActiveControl(app);
        const before = await computerUseVision.captureNow(720).catch(() => null);
        const res = await runNativeWindowGeometryAction({
          action,
          app,
          behindApp,
          x: typeof call.args.x === "number" ? call.args.x : undefined,
          y: typeof call.args.y === "number" ? call.args.y : undefined,
          width: typeof call.args.width === "number" ? call.args.width : undefined,
          height: typeof call.args.height === "number" ? call.args.height : undefined,
        });
        if (!res.ok) throw new Error(res.detail);
        await verifyComputerUseActionClosedLoop({
          actionLabel: `${action} ${app}`,
          expectedApp: behindApp ?? app,
          beforeSnapshot: before,
          settleMs: 160,
        }).catch(() => undefined);
      } else if (call.tool === "computer_undo") {
        const steps = typeof call.args.steps === "number" ? call.args.steps : 1;
        const undone = await undoLastUmaActions(steps);
        if (!undone.ok) throw new Error(undone.errors.join("; ") || "Nothing to undo");
      } else if (call.tool === "computer_stop") {
        await stopIncuComputerUse();
      } else if (call.tool === "record_mistake") {
        const res = await recordUmaMistake({
          mistake: String(call.args.mistake ?? call.args.what ?? "").trim(),
          topic:
            typeof call.args.topic === "string"
              ? call.args.topic
              : typeof call.args.subject === "string"
                ? call.args.subject
                : undefined,
          avoidRule: typeof call.args.avoid_rule === "string" ? call.args.avoid_rule : undefined,
          correctBehavior:
            typeof call.args.correct_behavior === "string"
              ? call.args.correct_behavior
              : typeof call.args.fix === "string"
                ? call.args.fix
                : undefined,
          situation: typeof call.args.situation === "string" ? call.args.situation : undefined,
          category: typeof call.args.category === "string" ? call.args.category : undefined,
          signal: opts.signal,
        });
        if (!res.ok) throw new Error(res.detail);
      } else if (call.tool === "record_lesson") {
        const res = await recordUmaLesson({
          lesson: String(call.args.lesson ?? call.args.do_rule ?? "").trim(),
          topic:
            typeof call.args.topic === "string"
              ? call.args.topic
              : typeof call.args.subject === "string"
                ? call.args.subject
                : undefined,
          doRule: typeof call.args.do_rule === "string" ? call.args.do_rule : undefined,
          situation: typeof call.args.situation === "string" ? call.args.situation : undefined,
          category: typeof call.args.category === "string" ? call.args.category : undefined,
          example: typeof call.args.example === "string" ? call.args.example : undefined,
          signal: opts.signal,
        });
        if (!res.ok) throw new Error(res.detail);
      } else if (call.tool === "record_todo") {
        const res = await recordUmaTodo({
          title: String(call.args.title ?? call.args.task ?? "").trim(),
          topic:
            typeof call.args.topic === "string"
              ? call.args.topic
              : typeof call.args.subject === "string"
                ? call.args.subject
                : undefined,
          dueIso:
            typeof call.args.due_iso === "string"
              ? call.args.due_iso
              : typeof call.args.due === "string"
                ? call.args.due
                : undefined,
          remindMinutesBefore:
            typeof call.args.remind_minutes_before === "number"
              ? call.args.remind_minutes_before
              : undefined,
          notes: typeof call.args.notes === "string" ? call.args.notes : undefined,
          addToCalendar: call.args.add_to_calendar !== false,
          signal: opts.signal,
        });
        if (!res.ok) throw new Error(res.detail);
      } else if (call.tool === "save_dna_field") {
        const fieldId = String(call.args.field_id ?? call.args.fieldId ?? call.args.id ?? "").trim();
        const value = String(call.args.value ?? "").trim();
        if (!fieldId || !value) throw new Error("save_dna_field requires field_id and value");
        const group =
          String(call.args.group ?? (fieldId.includes(".") ? fieldId.split(".")[0] : "profile")).trim() || "profile";
        const nowIso = new Date().toISOString();
        await engineJson(`/v1/memory/dna/entry/dna_identity/${encodeURIComponent(fieldId)}?owner_override=true`, {
          method: "PUT",
          json: {
            field_id: fieldId,
            group,
            value: value.slice(0, 600),
            confidence: 0.95,
            locked_by_owner: false,
            sources: [{ kind: "assistant_chat", ref: "watchman_chat", at: nowIso }],
            created_at: nowIso,
            updated_at: nowIso,
            owner_override: true,
          },
          signal: opts.signal,
          timeoutMs: 6_000,
        });
      } else if (call.tool === "set_relationship") {
        const rawAliases = call.args.aliases ?? call.args.nickname ?? call.args.aka;
        const aliases = Array.isArray(rawAliases)
          ? rawAliases.map((a) => String(a ?? "").trim()).filter(Boolean)
          : typeof rawAliases === "string"
            ? rawAliases
                .split(/[,;/]+/)
                .map((s) => s.trim())
                .filter(Boolean)
            : undefined;
        await upsertInterconnectedRelationship(
          {
            displayName: String(call.args.display_name ?? call.args.displayName ?? "").trim(),
            aliases,
            relation: typeof call.args.relation === "string" ? call.args.relation : undefined,
            channel: typeof call.args.channel === "string" ? call.args.channel : undefined,
            handle: typeof call.args.handle === "string" ? call.args.handle : undefined,
            mediaSharing:
              call.args.media_sharing === "allow" || call.args.media_sharing === "ask" || call.args.media_sharing === "deny"
                ? call.args.media_sharing
                : undefined,
            notes: typeof call.args.notes === "string" ? call.args.notes : undefined,
          },
          opts.signal,
        );
      } else if (call.tool === "outreach_prospect") {
        const res = await runOutreachProspect(
          {
            sources: Array.isArray(call.args.sources) ? call.args.sources.map(String) : undefined,
            queries: Array.isArray(call.args.queries) ? call.args.queries.map(String) : undefined,
            limit_per_query:
              typeof call.args.limit_per_query === "number" ? call.args.limit_per_query : undefined,
            auto_enrich: call.args.auto_enrich === true,
            auto_draft: call.args.auto_draft === true,
          },
          opts.signal,
        );
        if (!res.ok) throw new Error(res.error);
        details.push(
          `Outreach prospect run complete: ${String(res.data.added_count ?? 0)} new leads (${String(res.data.total_hits ?? 0)} hits).`,
        );
      } else if (call.tool === "outreach_enrich") {
        const id = String(call.args.prospect_id ?? call.args.id ?? "").trim();
        if (!id) throw new Error("outreach_enrich requires prospect_id");
        const websiteUrl =
          typeof call.args.website_url === "string" ? call.args.website_url : undefined;
        const res = await enrichOutreachProspect(id, websiteUrl, opts.signal);
        if (!res.ok) throw new Error(res.error);
        details.push(`Enriched prospect ${id} via Inbrowse company website scrape.`);
      } else if (call.tool === "outreach_draft") {
        const id = String(call.args.prospect_id ?? call.args.id ?? "").trim();
        if (!id) throw new Error("outreach_draft requires prospect_id");
        const res = await draftOutreachProspect(
          {
            prospect_id: id,
            channel: typeof call.args.channel === "string" ? call.args.channel : undefined,
            subject: typeof call.args.subject === "string" ? call.args.subject : undefined,
            body: typeof call.args.body === "string" ? call.args.body : undefined,
            send_now: call.args.send_now === true,
          },
          opts.signal,
        );
        if (!res.ok) throw new Error(res.error);
        details.push(`Outreach invite (${String(res.data.mode ?? "drafted")}) ready for ${id}.`);
      } else if (call.tool === "outreach_config") {
        const res = await updateOutreachConfig(call.args, opts.signal);
        if (!res.ok) throw new Error(res.error);
        details.push("Updated outreach campaign settings.");
      } else if (call.tool === "outreach_suppress") {
        const value = String(call.args.value ?? call.args.target ?? "").trim();
        if (!value) throw new Error("outreach_suppress requires value");
        const res = await suppressOutreachTarget(value, opts.signal);
        if (!res.ok) throw new Error(res.error);
        details.push(`Suppressed "${value}" from all future outreach.`);
      }
      executed.push(label);
    } catch (reason) {
      if (opts.signal?.aborted) throw reason;
      const msg = reason instanceof Error ? reason.message : String(reason);
      appLog("chat.watchman_action_error", `${label}: ${msg}`);
      failed.push({ tool: label, error: msg });
    }
  }
  return { executed, failed, ...(details.length ? { details } : {}) };
}

/**
 * Upserts a contact relationship & media sharing preference into `dna_relationships`
 * AND automatically syncs `people.family` / `people.friends` into `dna_identity` so
 * Chat, Email, WhatsApp, Profile, and the 30-field User DNA Helix stay interconnected.
 */
export async function upsertInterconnectedRelationship(
  input: {
    displayName: string;
    aliases?: readonly string[];
    relation?: string;
    channel?: string;
    handle?: string;
    mediaSharing?: "allow" | "ask" | "deny";
    notes?: string;
  },
  signal?: AbortSignal,
): Promise<boolean> {
  const displayName = input.displayName.trim();
  if (!displayName) return false;

  const { relationships } = await fetchDnaPersonalSlice(signal);
  const needle = displayName.toLowerCase();
  const inputAliasLowers = (input.aliases ?? []).map((a) => a.trim().toLowerCase()).filter(Boolean);
  const existing = relationships.find((r) => {
    const existingName = r.display_name.toLowerCase();
    const existingAliases = readRelationshipAliases(r.tone_notes).map((a) => a.toLowerCase());
    if (existingName === needle || existingAliases.includes(needle)) return true;
    return inputAliasLowers.some((a) => existingName === a || existingAliases.includes(a));
  });
  const contactId =
    existing?.contact_id ||
    `contact:${displayName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48)}`;
  const relation = input.relation ? normalizeRelationValue(input.relation) : existing?.relation || "contact";
  const tier = tierForRelation(relation);
  const channels: Record<string, string> = { ...(existing?.channels ?? {}) };
  if (input.channel?.trim()) {
    channels[input.channel.trim().toLowerCase()] = input.handle?.trim() || displayName;
  } else if (!Object.keys(channels).length) {
    channels.chat = displayName;
  }
  let toneNotes = existing?.tone_notes ?? "";
  if (input.aliases?.length) {
    const mergedAliases = [...readRelationshipAliases(toneNotes), ...input.aliases];
    toneNotes = writeRelationshipAliases(toneNotes, mergedAliases);
  }
  if (input.notes?.trim()) {
    const clean = input.notes.trim();
    if (!toneNotes.toLowerCase().includes(clean.toLowerCase())) {
      toneNotes = toneNotes ? `${toneNotes} | ${clean}` : clean;
    }
  }
  if (input.mediaSharing) {
    toneNotes = writeMediaSharingPolicy(toneNotes, input.mediaSharing);
  }

  await engineJson(`/v1/memory/dna/entry/dna_relationships/${encodeURIComponent(contactId)}`, {
    method: "PUT",
    json: {
      contact_id: contactId,
      display_name: displayName,
      relation,
      tier,
      channels,
      tone_notes: toneNotes,
      reply_policy: existing?.reply_policy || "draft_always",
      locked_by_owner: true,
    },
    signal,
    timeoutMs: 6_000,
  });

  const merged = [
    ...relationships.filter((r) => r.contact_id !== contactId),
    { contact_id: contactId, display_name: displayName, relation, tier, channels, tone_notes: toneNotes },
  ];
  const family = merged
    .filter((r) => isAssignedRelation(r.relation) && relationCategory(r.relation) === "family")
    .map((r) => `${r.display_name} (${formatRelationLabel(r.relation)})`);
  const friends = merged
    .filter((r) => isAssignedRelation(r.relation) && relationCategory(r.relation) === "friends")
    .map((r) => `${r.display_name} (${formatRelationLabel(r.relation)})`);
  const now = new Date().toISOString();
  await Promise.all([
    family.length
      ? engineJson("/v1/memory/dna/entry/dna_identity/people.family", {
          method: "PUT",
          json: {
            group: "people",
            value: family.join(", "),
            confidence: 0.95,
            locked_by_owner: false,
            sources: [{ kind: "chat_turn", ref: "watchman/chat/relationships", at: now }],
          },
          signal,
          timeoutMs: 5_000,
        })
      : Promise.resolve(null),
    friends.length
      ? engineJson("/v1/memory/dna/entry/dna_identity/people.friends", {
          method: "PUT",
          json: {
            group: "people",
            value: friends.join(", "),
            confidence: 0.95,
            locked_by_owner: false,
            sources: [{ kind: "chat_turn", ref: "watchman/chat/relationships", at: now }],
          },
          signal,
          timeoutMs: 5_000,
        })
      : Promise.resolve(null),
  ]).catch(() => undefined);
  return true;
}

/**
 * Passively detects relationship statements & media-sharing rules from any Chat message
 * (including when photos/media are attached) and updates User DNA in the background.
 */
export async function syncChatDetectedRelationshipAndMedia(
  message: string,
  hasMediaAttachments: boolean,
  signal?: AbortSignal,
): Promise<boolean> {
  const detected = detectChatRelationshipAndMedia(message);
  if (!detected) return false;
  try {
    return await upsertInterconnectedRelationship(
      {
        displayName: detected.displayName,
        relation: detected.relation,
        channel: "chat",
        mediaSharing: detected.mediaSharing ?? (hasMediaAttachments ? "allow" : undefined),
        notes: hasMediaAttachments ? "shared media in chat" : undefined,
      },
      signal,
    );
  } catch {
    return false;
  }
}
