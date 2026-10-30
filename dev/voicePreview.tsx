/*
 * DEV ONLY — not a build input (vite.config.ts lists the pages it builds), so
 * it never ships. Open /dev/voice-preview.html on the dev server to see voice
 * mode's figure in a plain browser: pick .vrm and .vrma files with the file
 * input, then Start. The files are read in the page and served to the app's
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

const FOLDER = "/picked";
const files = new Map<string, File>();
const query = new URLSearchParams(location.search);
const view = query.get("view") === "minibar" ? "minibar" : "panel";

mockWindows("main");
mockIPC(
  async (cmd, args) => {
    const a = (args ?? {}) as Record<string, unknown>;
    if (cmd === "read_binary_file") {
      const file = files.get(String(a.path));
      if (!file) throw new Error(`${String(a.path)}: not picked`);
      return file.arrayBuffer();
    }
    if (cmd === "list_dir") {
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
  const start = (picked: FileList | null) => {
    files.clear();
    for (const file of picked ?? []) files.set(`${FOLDER}/${file.name}`, file);
    const want = query.get("character") ?? "";
    const vrm = [...files.keys()].find((path) => path.endsWith(".vrm") && path.includes(want)) ?? "";
    saveAvatarPreferences({
      ...DEFAULT_AVATAR,
      kind: query.get("avatar") === "blob" ? "blob" : "vroid",
      folders: [FOLDER],
      character: vrm,
    });
    saveAvatarSize(query.get("size") ?? "small");
    if (view === "minibar") void listen(MINIBAR_HELLO_EVENT, () => void emit(MINIBAR_VOICE_EVENT, LISTENING));
    setStarted(true);
  };

  if (!started) {
    return (
      <div className="p-6 text-content">
        <input id="files" type="file" multiple accept=".vrm,.vrma" onChange={(e) => start(e.currentTarget.files)} />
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
