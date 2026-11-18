// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/*
 * The VRoid character (VrmAvatar.tsx) needs `blob:` in the app's connect-src.
 * GLTFLoader hands a .vrm's embedded textures to ImageBitmapLoader as blob:
 * URLs, which it reads with fetch(); fetch falls under connect-src, so without
 * `blob:` every texture was refused in WebView2, the texture was undefined and
 * three-vrm failed with "Cannot set properties of undefined (setting
 * 'colorSpace')" (the owner, localtest81, 2026-10-30). A blob: URL only
 * addresses data already in the page, so allowing it reaches nothing outside.
 */

type Security = { csp: string; devCsp: string };
const security = (
  JSON.parse(readFileSync(join(process.cwd(), "src-tauri", "tauri.conf.json"), "utf8")) as {
    app: { security: Security };
  }
).app.security;

/** The sources one directive of a CSP allows. */
function directive(csp: string, name: string): string[] {
  const found = csp
    .split(";")
    .map((part) => part.trim().split(/\s+/))
    .find(([key]) => key === name);
  return found ? found.slice(1) : [];
}

describe("the app's CSP lets a VRoid character's textures load", () => {
  for (const which of ["csp", "devCsp"] as const) {
    it(`${which}: connect-src allows blob:`, () => {
      expect(directive(security[which], "connect-src")).toContain("blob:");
    });

    it(`${which}: the images decoded from them may show (img-src blob:)`, () => {
      expect(directive(security[which], "img-src")).toContain("blob:");
    });

    it(`${which}: blob: is the only addition, not a wildcard`, () => {
      const sources = directive(security[which], "connect-src");
      expect(sources).not.toContain("*");
      expect(sources).not.toContain("data:");
      expect(sources).not.toContain("https:");
    });
  }
});
