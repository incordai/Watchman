// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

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
    plugins: [react(), tailwindcss()],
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
