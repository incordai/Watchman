// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// Speaks the Watchman voice help scripts ahead of time using Watchman's own
// local TTS engine (http://127.0.0.1:9180/v1/memory/tts/speak). Reads the
// hand-written JSON files in src/features/voice-help/content/ and writes:
//   public/voice-help/<id>.mp3          one recording per topic and shared line
//   public/voice-help/pages/<slug>.json one page's topics with their recordings
//   public/voice-help/index.json        shared lines, page files, every topic's asks
//
// Only clips whose words, voice, or speed changed (FNV-1a sayHash) are spoken
// again. Needs ffmpeg in PATH.
//
//   npm run gen:voice-help            generate only changed clips
//   npm run gen:voice-help -- --all   re-record every clip
//   npm run gen:voice-help -- --check verify every clip via local STT recall
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  VOICE_HELP_VOICE,
  kindOf,
  normalizePageId,
  pageSlug,
  problems,
  sayHash,
  words,
} from "../src/features/voice-help/model/voiceHelp.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(ROOT, "src", "features", "voice-help", "content");
const OUT = join(ROOT, "public", "voice-help");
const ENGINE = process.env.INCORD_MEMORY_ORIGIN
  ? `${process.env.INCORD_MEMORY_ORIGIN.replace(/\/+$/, "")}/v1/memory`
  : "http://127.0.0.1:9180/v1/memory";
const ALL = process.argv.includes("--all");
const CHECK = process.argv.includes("--check");

export function readVoiceHelpScripts(dir = SRC) {
  const shared = JSON.parse(readFileSync(join(dir, "_shared.json"), "utf8"));
  const pages = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".json") && !f.startsWith("_")).sort()) {
    const parsed = JSON.parse(readFileSync(join(dir, file), "utf8"));
    if (Array.isArray(parsed)) pages.push(...parsed);
    else pages.push(parsed);
  }
  return { shared, pages };
}

function readWav(buf) {
  let format = null;
  for (let at = 12; at + 8 <= buf.length; ) {
    const name = buf.toString("ascii", at, at + 4);
    const size = buf.readUInt32LE(at + 4);
    if (name === "fmt ") {
      format = {
        channels: buf.readUInt16LE(at + 10),
        rate: buf.readUInt32LE(at + 12),
        bits: buf.readUInt16LE(at + 22),
      };
    }
    if (name === "data") {
      if (!format) throw new Error("WAV has no format chunk");
      return {
        seconds: Math.min(size, buf.length - at - 8) / (format.bits / 8) / format.channels / format.rate,
      };
    }
    at += 8 + size + (size % 2);
  }
  throw new Error("WAV has no data chunk");
}

function ffmpeg(args, input) {
  return new Promise((resolve, reject) => {
    const p = spawn("ffmpeg", ["-y", "-loglevel", "error", ...args], {
      stdio: ["pipe", "pipe", "inherit"],
    });
    const chunks = [];
    p.stdout.on("data", (c) => chunks.push(c));
    p.on("error", reject);
    p.on("close", (code) =>
      code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(`ffmpeg exited ${code}`)),
    );
    p.stdin.end(input);
  });
}

async function speakClip(id, say) {
  const res = await fetch(`${ENGINE}/tts/speak`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: say, voice: VOICE_HELP_VOICE.voice, speed: VOICE_HELP_VOICE.speed }),
  });
  if (!res.ok) throw new Error(`${id}: voice engine answered ${res.status}`);
  const wav = Buffer.from(await res.arrayBuffer());
  const { seconds } = readWav(wav);
  await ffmpeg(["-i", "pipe:0", "-ac", "1", "-b:a", "48k", join(OUT, `${id}.mp3`)], wav);
  return Math.round(seconds * 100) / 100;
}

const RATE_16K = 16000;
const PIECE_MAX_S = 25;
const PIECE_MIN_S = 12;
const WINDOW_S = 0.02;

function atPauses(pcm) {
  const samples = pcm.length / 2;
  const win = Math.round(RATE_16K * WINDOW_S);
  const pieces = [];
  let start = 0;
  while (samples - start > PIECE_MAX_S * RATE_16K) {
    let cut = start + PIECE_MAX_S * RATE_16K;
    let quietest = Infinity;
    for (let at = start + PIECE_MIN_S * RATE_16K; at + win <= start + PIECE_MAX_S * RATE_16K; at += win) {
      let sum = 0;
      for (let i = at; i < at + win; i++) sum += Math.abs(pcm.readInt16LE(i * 2));
      if (sum < quietest) {
        quietest = sum;
        cut = at + Math.floor(win / 2);
      }
    }
    pieces.push(pcm.subarray(start * 2, cut * 2));
    start = cut;
  }
  pieces.push(pcm.subarray(start * 2));
  return pieces;
}

function wavOf(pcm) {
  const head = Buffer.alloc(44);
  head.write("RIFF", 0, "ascii");
  head.writeUInt32LE(36 + pcm.length, 4);
  head.write("WAVEfmt ", 8, "ascii");
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(RATE_16K, 24);
  head.writeUInt32LE(RATE_16K * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36, "ascii");
  head.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([head, pcm]);
}

async function heardBack(id, say) {
  const pcm = await ffmpeg(
    ["-i", join(OUT, `${id}.mp3`), "-ac", "1", "-ar", "16000", "-f", "s16le", "pipe:1"],
    Buffer.alloc(0),
  );
  const heard = [];
  for (const piece of atPauses(pcm)) {
    const res = await fetch(`${ENGINE}/stt/transcribe`, {
      method: "POST",
      headers: { "content-type": "audio/wav" },
      body: wavOf(piece),
    });
    if (!res.ok) throw new Error(`${id}: speech to text answered ${res.status}`);
    heard.push((await res.json()).text);
  }
  const text = heard.join(" ");
  const want = words(say);
  const got = new Set(words(text));
  return { recall: want.filter((w) => got.has(w)).length / Math.max(1, want.length), text };
}

async function main() {
  const { shared, pages } = readVoiceHelpScripts();
  const wrong = problems(pages, shared);
  if (wrong.length) {
    console.error(`voice help scripts have problems:\n- ${wrong.join("\n- ")}`);
    process.exit(1);
  }
  mkdirSync(join(OUT, "pages"), { recursive: true });

  const before = new Map();
  const oldIndex = join(OUT, "index.json");
  if (existsSync(oldIndex)) {
    const prev = JSON.parse(readFileSync(oldIndex, "utf8"));
    for (const [id, clip] of Object.entries(prev.clips ?? {})) before.set(id, clip);
    for (const [key, clip] of Object.entries(prev.shared ?? {})) before.set(`shared-${key}`, clip);
    for (const { file } of prev.pages ?? []) {
      const pagePath = join(OUT, "pages", file.split("/").pop());
      if (existsSync(pagePath)) {
        for (const t of JSON.parse(readFileSync(pagePath, "utf8")).topics ?? []) {
          before.set(t.id, t);
        }
      }
    }
  }

  let spoken = 0;
  let resumed = 0;
  const keep = new Set();
  const mp3Seconds = async (mp3Path) => {
    const pcm = await ffmpeg(["-i", mp3Path, "-ac", "1", "-ar", "16000", "-f", "s16le", "pipe:1"], Buffer.alloc(0));
    return Math.round((pcm.length / 2 / RATE_16K) * 100) / 100;
  };
  const record = async (id, say) => {
    const file = `${id}.mp3`;
    const filePath = join(OUT, file);
    const hash = sayHash(say);
    const old = before.get(id);
    keep.add(file);
    if (!ALL && old?.hash === hash && existsSync(filePath)) {
      return { file, seconds: old.seconds, hash };
    }
    if (!ALL && !old && existsSync(filePath) && statSync(filePath).size > 1024) {
      try {
        const seconds = await mp3Seconds(filePath);
        if (seconds > 0.2) {
          resumed++;
          return { file, seconds, hash };
        }
      } catch {
        // Corrupt/partial file: re-record below.
      }
    }
    process.stdout.write(`speaking ${id}… `);
    const seconds = await speakClip(id, say);
    console.log(`${seconds}s`);
    spoken++;
    return { file, seconds, hash };
  };

  const sharedOut = {};
  for (const [key, say] of Object.entries(shared)) {
    sharedOut[key] = { say, ...(await record(`shared-${key}`, say)) };
  }

  const pageFiles = [];
  const asks = [];
  for (const page of pages) {
    const path = normalizePageId(page.path);
    const topics = [];
    for (const t of page.topics) {
      const made = await record(t.id, t.say);
      topics.push({ ...t, path, ...made });
      asks.push({ id: t.id, path, title: t.title, asks: t.asks, kind: kindOf(t) });
    }
    const file = `pages/${pageSlug(path)}.json`;
    writeFileSync(join(OUT, file), `${JSON.stringify({ path, topics }, null, 1)}\n`);
    pageFiles.push({ path, file });
  }

  for (const f of readdirSync(OUT)) {
    if (f.endsWith(".mp3") && !keep.has(f)) rmSync(join(OUT, f));
  }
  const pageNames = new Set(pageFiles.map((p) => p.file.split("/").pop()));
  for (const f of readdirSync(join(OUT, "pages"))) {
    if (!pageNames.has(f)) rmSync(join(OUT, "pages", f));
  }

  const index = {
    voice: VOICE_HELP_VOICE.voice,
    speed: VOICE_HELP_VOICE.speed,
    shared: sharedOut,
    pages: pageFiles,
    asks,
  };
  writeFileSync(oldIndex, `${JSON.stringify(index, null, 1)}\n`);
  console.log(
    `voice help: ${asks.length} topics on ${pageFiles.length} pages, ${spoken} spoken now${resumed ? `, ${resumed} resumed` : ""}`,
  );

  if (CHECK) {
    let low = 0;
    const all = [
      ...Object.entries(shared).map(([k, say]) => [`shared-${k}`, say]),
      ...pages.flatMap((p) => p.topics.map((t) => [t.id, t.say])),
    ];
    for (const [id, say] of all) {
      const { recall, text } = await heardBack(id, say);
      const mark = recall < 0.8 ? "LISTEN" : "ok";
      if (recall < 0.8) low++;
      console.log(
        `${mark.padEnd(6)} ${id}: ${(recall * 100).toFixed(0)}% recall${recall < 0.8 ? ` | heard: ${text}` : ""}`,
      );
    }
    console.log(low ? `${low} recording(s) to listen to` : "every recording heard back with 80%+ recall");
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) await main();
