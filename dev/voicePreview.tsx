// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * DEV ONLY — not a build input (vite.config.ts lists the pages it builds), so
 * it never ships. Open /dev/voice-preview.html on the dev server to see voice
 * mode's figure in a plain browser: pick .vrm and .vrma files with the file
 * input, or "Start with nothing set" for the bundled character and clips. The files are read in the page and served to the app's
 * own code through Tauri's IPC mocks (`read_binary_file`, `list_dir`), so the
 * real VoiceMode.tsx and MiniBar.tsx draw them, and no path is written down.
 *
 * Query: `view=panel|minibar`, `avatar=vroid|blob`, `character=<part of a
 * .vrm's name>` (else the first), `size=<an AVATAR_SIZES id>`. The panel's
 * own Minimise button shows its pill.
 */
import { useRef, useState, type RefObject } from "react";
import { createRoot } from "react-dom/client";
import { emit, listen } from "@tauri-apps/api/event";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import "../src/styles/index.css";
import {
  applyAccentColor,
  applyThemeDarkLightness,
  applyThemePreference,
  applyThemeTint,
  loadAccentColor,
  loadThemeDarkLightness,
  loadThemeHue,
  loadThemePreference,
  loadThemeSaturation,
} from "../src/features/settings/model/appearance";
import { DEFAULT_AVATAR, saveAvatarPreferences, saveAvatarSize } from "../src/features/voice/model/avatar";
import { VoiceMode } from "../src/features/voice/ui/VoiceMode";
import { MiniBar } from "../src/features/minibar/ui/MiniBar";
import { MINIBAR_HELLO_EVENT, MINIBAR_VOICE_EVENT, type BarVoice } from "../src/features/minibar/model/minibar";
import { setVoiceModeOpen } from "../src/features/voice/model/notificationSpeech";
import { readReplyAloud } from "../src/features/voice/model/readAloud";

/*
 * A reply, said as a finished one is (readAloud.ts): its gesture's sound
 * first (model/clipSounds.ts), then the reply. For checking the character's
 * sounds from a test driver: `window.voicePreview.reply("All done.")`.
 */
(window as unknown as { voicePreview: unknown }).voicePreview = {
  reply: (text: string) => readReplyAloud({ from: "preview", reply: text, harness: "claude", cwd: "/" }),
};

const FOLDER = "/picked";
const files = new Map<string, File>();
const query = new URLSearchParams(location.search);
const view = query.get("view") === "minibar" ? "minibar" : "panel";

/*
 * The installer's resources (src-tauri/resources, bundle.resources), served
 * by the dev server: `resolveResource` answers `/resources/<name>` and
 * read_binary_file fetches it, so the bundled character and clips
 * (model/bundledVoice.ts) stand with nothing picked ("Start with nothing set").
 */
const RESOURCES = "/resources";
const resourceUrls: Record<string, string> = Object.fromEntries(
  Object.entries(
    import.meta.glob("../src-tauri/resources/voice/**/*.{vrm,vrma,mp3}", { query: "?url", import: "default", eager: true }) as Record<
      string,
      string
    >,
  ).map(([file, url]) => [`${RESOURCES}/${file.replace("../src-tauri/resources/", "")}`, url]),
);

mockWindows("main");
mockIPC(
  async (cmd, args) => {
    const a = (args ?? {}) as Record<string, unknown>;
    if (cmd === "plugin:path|resolve_directory") return `${RESOURCES}/${String(a.path)}`;
    if (cmd === "read_binary_file") {
      const url = resourceUrls[String(a.path)];
      if (url) return (await fetch(url)).arrayBuffer();
      const file = files.get(String(a.path));
      if (!file) throw new Error(`${String(a.path)}: not picked`);
      return file.arrayBuffer();
    }
    if (cmd === "list_dir") {
      const dir = `${String(a.path)}/`;
      if (dir.startsWith(`${RESOURCES}/`)) {
        return Object.keys(resourceUrls)
          .filter((path) => path.startsWith(dir) && !path.slice(dir.length).includes("/"))
          .map((path) => ({ name: path.slice(dir.length), path, isDir: false, ignored: false }));
      }
      if (a.path !== FOLDER) return [];
      return [...files.keys()].map((path) => ({ name: path.slice(FOLDER.length + 1), path, isDir: false, ignored: false }));
    }
    if (cmd === "agents_live") return [];
    return null;
  },
  { shouldMockEvents: true },
);

applyAccentColor(loadAccentColor());
applyThemeTint(loadThemeHue(), loadThemeSaturation());
applyThemeDarkLightness(loadThemeDarkLightness());
applyThemePreference(loadThemePreference());

const LISTENING: BarVoice = { state: "idle", status: "Listening", muted: false, speaking: false };

/**
 * A session's page behind the figure, as the app lays it out: the transcript
 * (scrolling, its scrollbar at the right) over the chat box, a stand-in for
 * Composer.tsx's `data-composer-box` that voice mode stands on. `anchor` is
 * the voice button's place inside it.
 */
function Backdrop({ anchor }: { anchor?: RefObject<HTMLSpanElement | null> }) {
  return (
    <div className="fixed inset-0 flex flex-col bg-[#1c1c1c] text-[14px] leading-7 text-content/70">
      <div className="min-h-0 flex-1 overflow-y-scroll p-6">
        {Array.from({ length: 40 }, (_, i) => (
          <p key={i}>
            Line {i + 1} of the conversation behind voice mode: the figure stands over it with nothing but its bar.
          </p>
        ))}
      </div>
      <div className="px-4 pb-4">
        <div data-composer-box="" className="flex h-24 items-end justify-end rounded-xl border border-content/15 bg-content/5 p-3">
          <span className="text-content/45">Ask, build, / for commands</span>
          <span ref={anchor} className="ml-auto text-content/60">mic</span>
        </div>
      </div>
    </div>
  );
}

function Preview() {
  const [started, setStarted] = useState(false);
  const anchor = useRef<HTMLSpanElement | null>(null);
  /** `picked` the files chosen, or null to start with nothing set. */
  const start = (picked: File[] | null) => {
    files.clear();
    if (picked === null) {
      // Nothing set: no saved choice at all, so the bundled character and clips stand.
      localStorage.removeItem("watchman.voice.avatar");
    } else {
      for (const file of picked) files.set(`${FOLDER}/${file.name}`, file);
      const want = query.get("character") ?? "";
      const vrm = [...files.keys()].find((path) => path.endsWith(".vrm") && path.includes(want)) ?? "";
      saveAvatarPreferences({
        ...DEFAULT_AVATAR,
        kind: query.get("avatar") === "blob" ? "blob" : "vroid",
        folders: [FOLDER],
        character: vrm,
      });
    }
    saveAvatarSize(query.get("size") ?? "small");
    if (view === "minibar") void listen(MINIBAR_HELLO_EVENT, () => void emit(MINIBAR_VOICE_EVENT, LISTENING));
    // Voice mode is open, as VoiceButton.tsx marks it: replies are said and the character makes its sounds.
    setVoiceModeOpen(true);
    setStarted(true);
  };

  if (!started) {
    return (
      <div className="p-6 text-content">
        <input id="files" type="file" multiple accept=".vrm,.vrma" onChange={(e) => start([...(e.currentTarget.files ?? [])])} />
        <button id="defaults" type="button" className="ml-4 underline" onClick={() => start(null)}>
          Start with nothing set
        </button>
      </div>
    );
  }
  return (
    <>
      <Backdrop anchor={view === "panel" ? anchor : undefined} />
      {view === "panel" ? (
        <VoiceMode
          anchor={anchor}
          dictation="idle"
          muted={false}
          busy={false}
          error={null}
          micLevel={() => 0}
          onToggleMic={() => undefined}
          onEnd={() => undefined}
        />
      ) : (
        <MiniBar />
      )}
    </>
  );
}

createRoot(document.getElementById("root") as HTMLElement).render(<Preview />);
