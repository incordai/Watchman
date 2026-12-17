// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { readdirSync, readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

/**
 * Ships `@moq/publish/assets/*` and `@moq/watch/assets/*` (AudioWorklets + `@moq/libav` WASM)
 * under `/moq-assets/` so macOS WKWebView and Safari have full 2-way Opus/AAC audio under strict CSP.
 */
function moqHostedAssetsPlugin(): Plugin {
  let root = "";
  const collectAssetFiles = (): Array<{ name: string; fullPath: string }> => {
    const baseDir = root || process.cwd();
    const req = createRequire(join(baseDir, "package.json"));
    const out = new Map<string, string>();
    for (const pkg of ["@moq/publish", "@moq/watch"]) {
      const candidates = [join(baseDir, "node_modules", pkg, "assets")];
      try {
        candidates.push(join(dirname(req.resolve(pkg)), "assets"));
      } catch {
        // ignore resolve fallback error
      }
      for (const assetsDir of candidates) {
        if (!existsSync(assetsDir)) continue;
        for (const name of readdirSync(assetsDir)) {
          if (!out.has(name)) out.set(name, join(assetsDir, name));
        }
        break;
      }
    }
    return Array.from(out.entries()).map(([name, fullPath]) => ({ name, fullPath }));
  };
  return {
    name: "moq-hosted-assets",
    configResolved(config) {
      root = config.root;
    },
    configureServer(server) {
      const files = new Map(collectAssetFiles().map((f) => [f.name, f.fullPath]));
      server.middlewares.use("/moq-assets", (req, res, next) => {
        const clean = (req.url || "").split("?")[0].replace(/^\/+/, "");
        const hit = files.get(clean);
        if (!hit) return next();
        res.setHeader(
          "Content-Type",
          clean.endsWith(".wasm") ? "application/wasm" : "application/javascript; charset=utf-8",
        );
        res.end(readFileSync(hit));
      });
    },
    buildStart() {
      for (const { name, fullPath } of collectAssetFiles()) {
        this.emitFile({
          type: "asset",
          fileName: `moq-assets/${name}`,
          source: readFileSync(fullPath),
        });
      }
    },
  };
}

/**
 * Ships `@mediapipe/tasks-audio/wasm/*` (and `@mediapipe/tasks-vision/wasm/*` when installed)
 * under `/mediapipe-wasm/audio/` and `/mediapipe-wasm/vision/` so macOS WKWebView and PWA run
 * MediaPipe neural TTS, Hand/Gesture, and Face tasks 100% locally under strict CSP without CDN calls.
 */
function mediapipeHostedAssetsPlugin(): Plugin {
  let root = "";
  const collectWasmDirs = (): Array<{ prefix: string; name: string; fullPath: string }> => {
    const baseDir = root || process.cwd();
    const out: Array<{ prefix: string; name: string; fullPath: string }> = [];
    const specs = [
      { pkg: "@mediapipe/tasks-audio", prefix: "audio" },
      { pkg: "@mediapipe/tasks-vision", prefix: "vision" },
    ];
    for (const { pkg, prefix } of specs) {
      const wasmDir = join(baseDir, "node_modules", pkg, "wasm");
      if (!existsSync(wasmDir)) continue;
      for (const name of readdirSync(wasmDir)) {
        // Ship standard non-module WASM pair (`*_wasm_internal.{js,wasm}`) to keep bundle lean
        if (name.includes("_module_")) continue;
        if (!name.endsWith(".wasm") && !name.endsWith(".js")) continue;
        out.push({ prefix, name, fullPath: join(wasmDir, name) });
      }
    }
    return out;
  };
  return {
    name: "mediapipe-hosted-assets",
    configResolved(config) {
      root = config.root;
    },
    configureServer(server) {
      const files = new Map(
        collectWasmDirs().map((f) => [`${f.prefix}/${f.name}`, f.fullPath]),
      );
      server.middlewares.use("/mediapipe-wasm", (req, res, next) => {
        const clean = (req.url || "").split("?")[0].replace(/^\/+/, "");
        const hit = files.get(clean);
        if (!hit) return next();
        res.setHeader(
          "Content-Type",
          clean.endsWith(".wasm") ? "application/wasm" : "application/javascript; charset=utf-8",
        );
        res.end(readFileSync(hit));
      });
    },
    buildStart() {
      for (const { prefix, name, fullPath } of collectWasmDirs()) {
        this.emitFile({
          type: "asset",
          fileName: `mediapipe-wasm/${prefix}/${name}`,
          source: readFileSync(fullPath),
        });
      }
    },
  };
}

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;

export default defineConfig(async ({ mode }) => {
  const stable = mode === "stable";
  // The hosted phone app (`npm run build:phone`, `src/platform/link`) is served
  // at the root of its own host (watchman.incord.ai), so its stored pairing is
  // that origin's alone; set WATCHMAN_PHONE_BASE to host it under a path instead.
  // @ts-expect-error process is a nodejs global
  const phoneBase: string = process.env.WATCHMAN_PHONE_BASE || "/";

  return {
    base: mode === "phone-link" ? phoneBase : "/",
    plugins: [moqHostedAssetsPlugin(), mediapipeHostedAssetsPlugin(), react(), tailwindcss()],
    // Scale app CSS without changing the units used by layouts.
    css: {
      postcss: {
        plugins: [{
          postcssPlugin: "watchman-font-size",
          // Scale explicit sizes after Tailwind generates its utilities.
          // Inherited, em and percentage sizes already follow the parent.
          // Topic: watchman font sizing
          Declaration: {
            "font-size": (declaration) => {
              const size = declaration.value;
              if (/^(?:\d*\.)?\d+(?:px|rem)$|^var\(--text-[\w-]+\)$/.test(size)) {
                declaration.value = `calc(${size} * var(--watchman-font-scale, 1.2))`;
              }
            },
          },
        }],
      },
    },
    clearScreen: false,
    optimizeDeps: {
      exclude: ["@moq/libav"],
    },
    worker: {
      format: "es",
    },
    build: {
      rollupOptions: {
        // The quick composer panel, the game window (`src-tauri/src/game_window.rs`) and
        // the minimized bar (`src-tauri/src/minibar.rs`) load their own pages so they do
        // not boot the whole workspace.
        input: {
          main: "index.html",
          quickComposer: "quick-composer.html",
          game: "game.html",
          minibar: "minibar.html",
          airHud: "air-hud.html",
          browserTooltip: "src/features/browser/tooltip.html",
          browserNotices: "src/app/shell/notices.html",
        },
      },
    },
    server: {
      port: 1420,
      strictPort: true,
      host: host || false,
      hmr: stable
        ? false
        : host
          ? {
              protocol: "ws",
              host,
              port: 1421,
            }
          : undefined,
      watch: {
        ignored: stable ? ["**/*"] : ["**/src-tauri/**"],
      },
    },
  };
});
