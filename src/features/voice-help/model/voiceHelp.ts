// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// The Watchman voice help guide: what it can say and how a question finds the
// right topic with no language model anywhere. Ported from incord-website's
// voice-guide.ts so every answer is written by hand in src/features/voice-help/content/,
// optionally pre-recorded ahead of time by scripts/gen-voice-help.mjs using
// Watchman's local TTS engine, and matched offline by word weights, synonyms
// and edit-distance tolerance.
//
// Explicit .ts-free imports only: this module is loaded by Vite, by Vitest, and
// by Node's scripts/gen-voice-help.mjs (--experimental-strip-types).

/** One thing the guide can explain: a page summary, a setting/control, or a Q&A answer. */
export interface VoiceHelpTopic {
  /** Unique across Watchman; also the pre-recorded MP3 file name (<id>.mp3). */
  id: string;
  /** Short label shown to the user: "Orchestrator mode and how the process works". */
  title: string;
  /** Spoken explanation, written to read cleanly aloud. */
  say: string;
  /** Natural ways a user might ask for this topic. The matcher reads these and the title. */
  asks: string[];
  /**
   * Element this topic explains: matches `[data-setting-id="<anchor>"]` or
   * `[data-voice="<anchor>"]`. Absent for whole-page summaries (`page: true`).
   */
  anchor?: string;
  /** The whole-page explanation offered by "Explain this page". At most one per page. */
  page?: boolean;
  /** Topic IDs shown as clickable follow-up buttons while/after this topic plays. */
  choices?: string[];
}

/** One Watchman page or settings section's hand-written script. */
export interface VoiceHelpPage {
  /** Logical page ID: "composer", "sessions", "chat", "settings/general", etc. */
  path: string;
  topics: VoiceHelpTopic[];
}

/** Shared helper lines spoken across every page. */
export interface VoiceHelpSharedLines {
  offer: string;
  hello: string;
  noMatch: string;
}

/** A topic bound to its page path for matching and navigation. */
export interface VoiceHelpEntry extends VoiceHelpTopic {
  path: string;
  kind: TopicKind;
}

/**
 * Tie-break priority between equal match scores: a direct answer beats a page
 * summary, which beats a specific anchored part.
 */
export type TopicKind = "answer" | "page" | "part";

export function kindOf(topic: Pick<VoiceHelpTopic, "anchor" | "page">): TopicKind {
  return topic.page ? "page" : topic.anchor ? "part" : "answer";
}

export type Askable = Pick<VoiceHelpTopic, "id" | "title" | "asks"> & {
  path: string;
  kind?: TopicKind;
};

/** A published recording entry in `public/voice-help/index.json` / `pages/<slug>.json`. */
export interface PublishedVoiceHelpClip {
  say: string;
  file: string;
  seconds: number;
  hash: string;
}

/** A topic as published in `public/voice-help/pages/<slug>.json`. */
export interface PublishedVoiceHelpTopic extends VoiceHelpTopic {
  path: string;
  file: string;
  seconds: number;
  hash: string;
}

/** `public/voice-help/index.json`: matches incord-website's published index shape. */
export interface PublishedVoiceHelpIndex {
  voice: string;
  speed: number;
  shared: Record<keyof VoiceHelpSharedLines, PublishedVoiceHelpClip>;
  pages: { path: string; file: string }[];
  asks: Askable[];
}

/** `public/voice-help/pages/<slug>.json`: one page's published topics with their recordings. */
export interface PublishedVoiceHelpPage {
  path: string;
  topics: PublishedVoiceHelpTopic[];
}

/** Dispatched on window before the help blob speaks so other audio pauses cleanly. */
export const VOICE_HELP_SPEAKING_EVENT = "voice-help:speaking";

/** Default voice for pre-recorded help clips, matching incord-website and Watchman's default engine voice. */
export const VOICE_HELP_VOICE = { voice: "af_heart", speed: 0.92 } as const;

/** Longest spoken answer in characters: ~45 seconds at the guide's speed. */
export const MAX_SAY = 900;

/** Minimum score required before the guide answers instead of offering closest suggestions. */
export const MATCH_FLOOR = 0.34;

/** Normalized page key: trimmed, no leading or trailing slashes. */
export function normalizePageId(path: string): string {
  return path.trim().replace(/^\/+|\/+$/g, "") || "composer";
}

/** File slug for a page's published JSON in `public/voice-help/pages/<slug>.json`. */
export function pageSlug(path: string): string {
  return normalizePageId(path).replace(/\//g, "-");
}

/**
 * FNV-1a fingerprint of a clip's spoken words, voice, and speed so the generator
 * only re-records clips whose text or voice parameters changed.
 */
export function sayHash(
  say: string,
  voice: string = VOICE_HELP_VOICE.voice,
  speed: number = VOICE_HELP_VOICE.speed,
): string {
  const text = `${voice}|${speed}|${say}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** Estimates which sentence is currently spoken from playback progress `0..1`. */
export function sentenceAt(say: string, fraction: number): string {
  const parts =
    say
      .match(/[^.!?]+[.!?]*/g)
      ?.map((s) => s.trim())
      .filter(Boolean) ?? [say];
  if (parts.length <= 1) return parts[0] ?? say;
  const clamped = Math.max(0, Math.min(1, Number.isFinite(fraction) ? fraction : 0));
  const total = parts.reduce((n, s) => n + s.length, 0);
  let at = 0;
  for (const s of parts) {
    at += s.length;
    if (at / total >= clamped) return s;
  }
  return parts[parts.length - 1] ?? say;
}

// ── Offline Matching ────────────────────────────────────────────────────────

const STOP = new Set(
  "a an the is are was were be been am do does did doing done can could will would should shall may might must i me my you your yours we us our it its this that these those there here what whats which who whom how why when where of to in on for with at by from about into over as and or but if then than so not no yes please tell explain show give get got let lets know want like just also some any much many more most very really one thing things work works working use using used make makes".split(
    " ",
  ),
);

/** Synonyms folded to a shared term so plain user wording finds the right setting or feature. */
const SAME: Record<string, string> = {
  cost: "price",
  costs: "price",
  pricing: "price",
  prices: "price",
  cheap: "price",
  cheaper: "price",
  money: "price",
  token: "token",
  tokens: "token",
  remember: "memory",
  remembers: "memory",
  memories: "memory",
  recall: "memory",
  forget: "memory",
  forgets: "memory",
  phone: "phone",
  mobile: "phone",
  iphone: "phone",
  android: "phone",
  tablet: "phone",
  safe: "guard",
  safety: "guard",
  block: "guard",
  blocks: "guard",
  guards: "guard",
  guardrail: "guard",
  guardrails: "guard",
  rules: "rule",
  policy: "rule",
  policies: "rule",
  team: "team",
  teammate: "team",
  teammates: "team",
  crew: "team",
  sync: "sync",
  model: "model",
  models: "model",
  llm: "model",
  llms: "model",
  agents: "agent",
  subagents: "subagent",
  shortcut: "keybinding",
  shortcuts: "keybinding",
  hotkey: "keybinding",
  hotkeys: "keybinding",
  keybindings: "keybinding",
  mic: "voice",
  microphone: "voice",
  dictate: "voice",
  dictation: "voice",
  speak: "voice",
  speech: "voice",
  tts: "voice",
  stt: "voice",
  dark: "theme",
  light: "theme",
  color: "theme",
  colors: "theme",
  colour: "theme",
  wallpaper: "background",
  glass: "translucency",
  blur: "translucency",
  transparent: "translucency",
  branch: "git",
  branches: "git",
  commit: "git",
  commits: "git",
  diff: "diff",
  diffs: "diff",
  pr: "pull",
  prs: "pull",
  mr: "pull",
  issue: "issue",
  issues: "issue",
  secret: "secret",
  secrets: "secret",
  password: "secret",
  passwords: "secret",
  apikey: "secret",
  keychain: "secret",
  compress: "compact",
  compression: "compact",
  shrink: "compact",
  warm: "cache",
  cold: "cache",
  dot: "cache",
  mascot: "pet",
  runner: "pet",
  kai: "pet",
  pacman: "arcade",
  snake: "arcade",
  chess: "arcade",
  games: "arcade",
  game: "arcade",
  sandbox: "worktree",
  worktrees: "worktree",
  input: "composer",
  prompt: "composer",
  chatbox: "composer",
  settings: "setting",
  setting: "setting",
  options: "setting",
  option: "setting",
  mute: "notification",
  alerts: "notification",
  alert: "notification",
  notify: "notification",
  notifications: "notification",
  chime: "sound",
  sounds: "sound",
  browser: "browser",
  screenshot: "snapshot",
  screenshots: "snapshot",
  snapshots: "snapshot",
};

export function stem(w: string): string {
  if (w.length <= 4 || w.endsWith("ss")) return w;
  if (w.endsWith("ies")) return `${w.slice(0, -3)}y`;
  if (/(ches|shes|sses|xes)$/.test(w)) return w.slice(0, -2);
  if (w.endsWith("ing") && w.length > 5) return w.slice(0, -3).replace(/(.)\1$/, "$1");
  if (w.endsWith("ed") && w.length > 5) return w.slice(0, -2);
  if (w.endsWith("s")) return w.slice(0, -1);
  return w;
}

export function words(text: string): string[] {
  const out: string[] = [];
  const plain = text
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/\bhow much\b/g, " price ");
  for (const raw of plain.split(/[^a-z0-9%]+/)) {
    if (!raw || STOP.has(raw)) continue;
    const w = SAME[raw] ?? SAME[stem(raw)] ?? stem(raw);
    if (!STOP.has(w)) out.push(w);
  }
  return out;
}

function nearly(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length < 5 || b.length < 5 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else {
      i++;
      j++;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

export interface Match<T extends Askable = Askable> {
  topic: T;
  score: number;
}

export function rank<T extends Askable>(question: string, topics: readonly T[], onPath?: string): Match<T>[] {
  const q = [...new Set(words(question))];
  if (!q.length) return [];

  const active = onPath ? normalizePageId(onPath) : undefined;
  const phrasings = topics.map((t) =>
    [t.title, ...t.asks].map((p) => [...new Set(words(p))]).filter((p) => p.length > 0),
  );
  const df = new Map<string, number>();
  for (const list of phrasings) {
    for (const w of new Set(list.flat())) {
      df.set(w, (df.get(w) ?? 0) + 1);
    }
  }
  const weight = (w: string) => Math.log(1 + topics.length / (df.get(w) ?? 0.5));
  const qWeight = q.reduce((sum, w) => sum + weight(w), 0);

  const scored = topics.map((topic, i) => {
    let best = 0;
    phrasings[i]!.forEach((p, n) => {
      const pWeight = p.reduce((sum, w) => sum + weight(w), 0);
      let hit = 0;
      let qHit = 0;
      for (const w of p) if (q.some((x) => nearly(x, w))) hit += weight(w);
      for (const x of q) if (p.some((w) => nearly(x, w))) qHit += weight(x);
      const score = (hit / pWeight) * Math.sqrt(qHit / qWeight) * (n === 0 ? 0.85 : 1);
      if (score > best) best = score;
    });
    const boost = active && normalizePageId(topic.path) === active ? 1.08 : 1;
    return { topic, score: Math.min(1, best) * boost };
  });

  const order: Record<TopicKind, number> = { answer: 0, page: 1, part: 2 };
  const tie = (m: Match<T>) =>
    (active && normalizePageId(m.topic.path) === active ? 0 : 3) + order[m.topic.kind ?? "answer"];
  return scored
    .filter((m) => m.score > 0)
    .sort((a, b) => (Math.abs(b.score - a.score) > 1e-9 ? b.score - a.score : tie(a) - tie(b)));
}

export function asksAboutThisPage(question: string): boolean {
  return /\b(this|the|current)\s+(page|screen|section|tab|box)\b/i.test(question);
}

export function bestMatch<T extends Askable>(
  question: string,
  topics: readonly T[],
  onPath?: string,
): Match<T> | null {
  const [top] = rank(question, topics, onPath);
  return top && top.score >= MATCH_FLOOR ? top : null;
}

/** Validates every script page and shared line; empty array means fit for TTS generation. */
export function problems(pages: readonly VoiceHelpPage[], shared: VoiceHelpSharedLines): string[] {
  const out: string[] = [];
  const ids = new Set<string>();
  const paths = new Set<string>();
  for (const [key, say] of Object.entries(shared)) {
    if (!say?.trim()) out.push(`shared line "${key}" is empty`);
    if (say && /https?:\/\/|`|\{|\}/.test(say)) {
      out.push(`shared line "${key}" has a URL or code, which does not read aloud`);
    }
  }
  const allIds = new Set(pages.flatMap((p) => p.topics.map((t) => t.id)));
  for (const page of pages) {
    for (const t of page.topics) {
      for (const c of t.choices ?? []) {
        if (c === t.id) out.push(`${page.path} ${t.id}: lists itself as a choice`);
        else if (!allIds.has(c)) out.push(`${page.path} ${t.id}: choice "${c}" is not a topic`);
      }
    }
  }
  for (const page of pages) {
    const key = normalizePageId(page.path);
    if (page.path !== key) out.push(`${page.path}: path must be normalized ("${key}")`);
    if (paths.has(key)) out.push(`${page.path}: duplicate page path`);
    paths.add(key);
    const anchors = new Set<string>();
    const summaries = page.topics.filter((t) => t.page).length;
    if (summaries > 1) out.push(`${page.path}: more than one whole-page topic`);
    if (summaries === 0) out.push(`${page.path}: no whole-page summary ("page": true)`);
    for (const t of page.topics) {
      const at = `${page.path} ${t.id}`;
      if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(t.id)) {
        out.push(`${at}: id must be lowercase words joined by "-"`);
      }
      if (ids.has(t.id)) out.push(`${at}: id used twice`);
      ids.add(t.id);
      if (!t.title?.trim()) out.push(`${at}: no title`);
      if (!t.say?.trim()) out.push(`${at}: nothing to say`);
      if ((t.say ?? "").length > MAX_SAY) {
        out.push(`${at}: says ${t.say.length} characters, more than ${MAX_SAY}`);
      }
      if (!Array.isArray(t.asks) || t.asks.length < 2) {
        out.push(`${at}: needs at least two ways to ask`);
      }
      if (t.anchor && t.page) out.push(`${at}: a topic is a page part or the whole page, not both`);
      if (t.anchor) {
        if (anchors.has(t.anchor)) out.push(`${at}: anchor "${t.anchor}" used twice`);
        anchors.add(t.anchor);
      }
      if (/https?:\/\/|`|\{|\}/.test(t.say)) {
        out.push(`${at}: has a URL or code, which does not read aloud`);
      }
    }
  }
  return out;
}
