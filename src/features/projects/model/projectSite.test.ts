// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { detectSite, packageManagerOf, readServedPort, scriptCommand } from "./projectSite";

const pkg = (scripts: Record<string, string>, dependencies: Record<string, string> = {}, devDependencies: Record<string, string> = {}) =>
  JSON.stringify({ name: "app", scripts, dependencies, devDependencies });

describe("what a folder runs to serve its site", () => {
  it("runs the dev script first, then start, preview and serve", () => {
    expect(detectSite({ packageJson: pkg({ start: "node s.js", dev: "node d.js" }), names: ["package.json"] })?.command).toBe("npm run dev");
    expect(detectSite({ packageJson: pkg({ start: "node s.js", preview: "p" }), names: [] })?.command).toBe("npm start");
    expect(detectSite({ packageJson: pkg({ preview: "vite preview" }), names: [] })?.command).toBe("npm run preview");
    expect(detectSite({ packageJson: pkg({ serve: "serve ." }), names: [] })?.command).toBe("npm run serve");
    expect(detectSite({ packageJson: pkg({ build: "tsc" }), names: [] })).toBeNull();
  });

  it("uses the package manager the folder's lock file names", () => {
    expect(packageManagerOf(["pnpm-lock.yaml"])).toBe("pnpm");
    expect(packageManagerOf(["yarn.lock"])).toBe("yarn");
    expect(packageManagerOf(["bun.lockb"])).toBe("bun");
    expect(packageManagerOf(["bun.lock"])).toBe("bun");
    expect(packageManagerOf(["package-lock.json"])).toBe("npm");
    expect(packageManagerOf([])).toBe("npm");
    expect(scriptCommand("pnpm", "dev")).toBe("pnpm dev");
    expect(scriptCommand("yarn", "start")).toBe("yarn start");
    expect(scriptCommand("bun", "dev")).toBe("bun run dev");
    const detected = detectSite({ packageJson: pkg({ dev: "vite" }, {}, { vite: "5" }), names: ["pnpm-lock.yaml"] });
    expect(detected?.command).toBe("pnpm dev");
    expect(detected?.networkCommand).toBe("pnpm dev --host");
  });

  it.each([
    ["vite", { vite: "^5" }, "vite", "Vite", 5173, "npm run dev -- --host"],
    ["next", { next: "14" }, "next dev", "Next.js", 3000, "npm run dev -- -H 0.0.0.0"],
    ["astro", { astro: "4" }, "astro dev", "Astro", 4321, "npm run dev -- --host"],
    ["nuxt", { nuxt: "3" }, "nuxt dev", "Nuxt", 3000, "npm run dev -- --host"],
    ["angular", { "@angular/cli": "17" }, "ng serve", "Angular", 4200, "npm run dev -- --host 0.0.0.0"],
    ["react-scripts", { "react-scripts": "5" }, "react-scripts start", "Create React App", 3000, "HOST=0.0.0.0 npm run dev"],
    ["parcel", { parcel: "2" }, "parcel index.html", "Parcel", 1234, "npm run dev -- --host 0.0.0.0"],
    ["webpack", { "webpack-dev-server": "4" }, "webpack serve", "webpack", 8080, "npm run dev -- --host 0.0.0.0"],
  ])("knows %s, its default port and how it is told to listen on the network", (kind, dependencies, body, label, port, network) => {
    const detected = detectSite({ packageJson: pkg({ dev: body }, dependencies), names: [] });
    expect(detected).toMatchObject({ kind, label, defaultPort: port, command: "npm run dev", networkCommand: network, listensOnNetwork: false });
  });

  it("names the tool from the script's own text when it is not a dependency (a global install)", () => {
    expect(detectSite({ packageJson: pkg({ dev: "vite --port 3001" }), names: [] })).toMatchObject({ kind: "vite" });
  });

  it("knows a script that already listens on the network, and needs no other command", () => {
    const detected = detectSite({ packageJson: pkg({ dev: "vite --host" }, {}, { vite: "5" }), names: [] });
    expect(detected).toMatchObject({ listensOnNetwork: true, networkCommand: null });
    expect(detectSite({ packageJson: pkg({ dev: "next dev -H 0.0.0.0" }, { next: "14" }), names: [] })).toMatchObject({ listensOnNetwork: true });
  });

  it("runs a script it knows nothing about as written, and reads the port from its output", () => {
    expect(detectSite({ packageJson: pkg({ start: "node server.js" }), names: [] })).toMatchObject({
      kind: "node-script",
      command: "npm start",
      networkCommand: null,
      listensOnNetwork: false,
    });
  });

  it("serves a folder with only an index.html as a plain page, which listens on every interface", () => {
    expect(detectSite({ packageJson: null, names: ["index.html", "style.css"] }, { windows: false })).toMatchObject({
      kind: "static",
      command: "python3 -m http.server 8000",
      defaultPort: 8000,
      listensOnNetwork: true,
      networkCommand: null,
    });
    expect(detectSite({ packageJson: null, names: ["index.html"] }, { windows: true })?.command).toBe("python -m http.server 8000");
  });

  it("finds nothing in an empty folder, or when package.json is not valid JSON and no page is there", () => {
    expect(detectSite({ packageJson: null, names: [] })).toBeNull();
    expect(detectSite({ packageJson: "{ not json", names: ["README.md"] })).toBeNull();
    expect(detectSite({ packageJson: "[]", names: [] })).toBeNull();
    // An invalid package.json beside an index.html is still a page.
    expect(detectSite({ packageJson: "{", names: ["index.html"] })?.kind).toBe("static");
  });
});

describe("the port a site prints", () => {
  it("reads Vite's local and network addresses, colors removed", () => {
    const output = "\x1b[32m  VITE v5.0.0\x1b[39m  ready in 312 ms\r\n  \x1b[1m➜\x1b[22m  Local:   \x1b[36mhttp://localhost:\x1b[1m5173\x1b[22m/\x1b[39m\r\n  ➜  Network: http://192.168.1.20:5173/\r\n";
    expect(readServedPort(output)).toEqual({ port: 5173, network: true, url: "http://localhost:5173/" });
  });

  it("says a site that printed only a localhost address does not listen on the network", () => {
    expect(readServedPort("  ➜  Local:   http://localhost:5173/\r\n  ➜  Network: use --host to expose\r\n")).toEqual({
      port: 5173,
      network: false,
      url: "http://localhost:5173/",
    });
    expect(readServedPort("ready - started server on 127.0.0.1:3000")).toMatchObject({ port: 3000, network: false });
    expect(readServedPort("Server listening at http://[::1]:4000")).toMatchObject({ port: 4000, network: false });
  });

  it("reads Next.js, Python's http.server and Create React App", () => {
    expect(readServedPort("  ▲ Next.js 14\n  - Local:        http://localhost:3000\n  - Network:      http://192.168.0.7:3000")).toMatchObject({ port: 3000, network: true });
    expect(readServedPort("Serving HTTP on 0.0.0.0 port 8000 (http://0.0.0.0:8000/) ...")).toMatchObject({ port: 8000, network: true });
    expect(readServedPort("Serving HTTP on :: port 8000 (http://[::]:8000/) ...")).toMatchObject({ port: 8000, network: true });
    expect(readServedPort("Local:            http://localhost:3000\nOn Your Network:  http://192.168.1.5:3000")).toMatchObject({ port: 3000, network: true });
  });

  it("reads an address with no scheme and a plain 'listening on port' line", () => {
    expect(readServedPort("started server on 0.0.0.0:3000")).toEqual({ port: 3000, network: true, url: null });
    expect(readServedPort("Express listening on port 3456")).toMatchObject({ port: 3456, network: false, url: "http://localhost:3456/" });
  });

  it("is null until an address has been printed, and for numbers that are not ports", () => {
    expect(readServedPort("")).toBeNull();
    expect(readServedPort("> app@1.0.0 dev\n> vite\n")).toBeNull();
    expect(readServedPort("compiled 12 modules in 5000 ms")).toBeNull();
    expect(readServedPort("http://localhost:99999/")).toBeNull();
  });
});
