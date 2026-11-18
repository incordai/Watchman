// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// Builds the character gallery: the VRoid characters Settings › Voice offers
// as downloads (src-tauri/src/voice_characters.rs reads it from the gallery
// repository named in src-tauri/character-gallery.json).
//
//   node scripts/voice-characters.mjs <folder of .vrm files> [--out <folder>]
//
// Each .vrm's licence is read from its own VRM meta (VRM 0.x `VRM.meta`, with
// a VRoid Hub licence URL or a Creative Commons licence name; VRM 1.0
// `VRMC_vrm.meta`). A character is admitted only when its licence allows
// corporate commercial use AND redistribution, and, when it asks for credit,
// only with an author to credit. Every other file is refused, with a line
// saying why. With --out, the folder gets what the gallery repository holds:
// catalog.json (each character's name, file, author, licence URL, credit,
// sha256 and size), README.md listing each one's author, licence and credit,
// SHA256SUMS, and the admitted .vrm files. Without --out it only reports.
//
// Adding a character: drop its .vrm into the folder, run this, commit the
// gallery folder to the gallery repository. Tested by voice-characters.test.mjs
// (`npm run test:scripts`).

import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Never offered, whatever their files say (the owner, 2026-10-31). */
export const NEVER = new Set(["sora-yellow", "sana"]);

/** Creative Commons licence names a VRM 0.x file may carry, and what they allow. */
const CREATIVE_COMMONS = {
  CC0: { url: "https://creativecommons.org/publicdomain/zero/1.0/", credit: false, commercial: true, redistribution: true, modification: true },
  CC_BY: { url: "https://creativecommons.org/licenses/by/4.0/", credit: true, commercial: true, redistribution: true, modification: true },
  CC_BY_SA: { url: "https://creativecommons.org/licenses/by-sa/4.0/", credit: true, commercial: true, redistribution: true, modification: true },
  CC_BY_ND: { url: "https://creativecommons.org/licenses/by-nd/4.0/", credit: true, commercial: true, redistribution: true, modification: false },
  CC_BY_NC: { url: "https://creativecommons.org/licenses/by-nc/4.0/", credit: true, commercial: false, redistribution: true, modification: true },
  CC_BY_NC_SA: { url: "https://creativecommons.org/licenses/by-nc-sa/4.0/", credit: true, commercial: false, redistribution: true, modification: true },
  CC_BY_NC_ND: { url: "https://creativecommons.org/licenses/by-nc-nd/4.0/", credit: true, commercial: false, redistribution: true, modification: false },
};

/** The glTF JSON of a .vrm (a binary glTF), or null when it is not one. */
export function gltfJson(bytes) {
  if (bytes.length < 20 || bytes.toString("ascii", 0, 4) !== "glTF") return null;
  const length = bytes.readUInt32LE(12);
  if (bytes.toString("ascii", 16, 20) !== "JSON") return null;
  return JSON.parse(bytes.toString("utf8", 20, 20 + length));
}

const text = (value) => (typeof value === "string" ? value.trim() : "");

/**
 * What a VRM's meta says about its licence, the same for VRM 0.x and 1.0:
 * its name and author, its licence URL, and whether it allows corporate
 * commercial use, redistribution and modification, and asks for credit.
 * `known` is false when the terms can't be read.
 */
export function licenceOf(gltf) {
  const v1 = gltf?.extensions?.VRMC_vrm?.meta;
  if (v1) {
    const authors = Array.isArray(v1.authors) ? v1.authors.map(text).filter(Boolean) : [];
    return {
      known: true,
      name: text(v1.name),
      author: authors.join(", "),
      licenceUrl: text(v1.licenseUrl),
      corporate: v1.commercialUsage === "corporation",
      redistribution: v1.allowRedistribution === true,
      modification: v1.modification !== "prohibited",
      credit: v1.creditNotation === "required",
      sexual: v1.allowExcessivelySexualExpression === true,
      violent: v1.allowExcessivelyViolentExpression === true,
      vroidHub: false,
    };
  }
  const v0 = gltf?.extensions?.VRM?.meta;
  if (!v0) return null;
  const base = { name: text(v0.title), author: text(v0.author) };
  const url = text(v0.otherLicenseUrl) || text(v0.otherPermissionUrl);
  if (/^https:\/\/hub\.vroid\.com\/license\?/.test(url)) {
    const terms = new URL(url).searchParams;
    return {
      ...base,
      known: true,
      licenceUrl: url,
      corporate: terms.get("corporate_commercial_use") === "allow",
      redistribution: terms.get("redistribution") === "allow",
      modification: terms.get("modification") === "allow",
      credit: terms.get("credit") === "necessary",
      sexual: terms.get("sexual_expression") === "allow",
      violent: terms.get("violent_expression") === "allow",
      vroidHub: true,
    };
  }
  const cc = CREATIVE_COMMONS[text(v0.licenseName)];
  if (cc) {
    return {
      ...base,
      known: true,
      licenceUrl: cc.url,
      corporate: cc.commercial && v0.commercialUssageName === "Allow",
      redistribution: cc.redistribution,
      modification: cc.modification,
      credit: cc.credit,
      sexual: v0.sexualUssageName === "Allow",
      violent: v0.violentUssageName === "Allow",
      vroidHub: false,
    };
  }
  if (text(v0.licenseName) === "Redistribution_Prohibited") {
    return { ...base, known: true, licenceUrl: url, corporate: false, redistribution: false, modification: false, credit: false, vroidHub: false };
  }
  return { ...base, known: false, licenceUrl: url };
}

/** Why `id` with `licence` may not be offered, or null when it may. */
export function refusal(id, licence) {
  if (!licence) return "it has no VRM meta";
  if (!licence.known) return "its licence terms can't be read from its meta";
  if (!licence.corporate) return "its licence does not allow corporate commercial use";
  if (!licence.redistribution) return "its licence forbids redistribution";
  if (licence.credit && !licence.author) return "its licence requires credit but it names no author";
  if (!licence.licenceUrl) return "it names no licence URL";
  if (NEVER.has(id)) return "the owner said never to offer it";
  return null;
}

/** The licence in a sentence, for Settings › Voice. */
export function licenceSummary(licence) {
  const allowed = ["Commercial use", "redistribution", ...(licence.modification ? ["modification"] : [])];
  const list = allowed.length === 3 ? `${allowed[0]}, ${allowed[1]} and ${allowed[2]}` : `${allowed[0]} and ${allowed[1]}`;
  const parts = [`${list} allowed`, licence.credit ? "credit required" : "credit not required"];
  if (licence.sexual === false && licence.violent === false) parts.push("no sexual or violent expression");
  else if (licence.sexual === false) parts.push("no sexual expression");
  else if (licence.violent === false) parts.push("no violent expression");
  return `${parts.join("; ")}.`;
}

/** What Settings › Voice calls a character: its file's name, capitalised ("sora-red" → "Sora red"). */
export const labelFor = (id) => (id.charAt(0).toUpperCase() + id.slice(1)).replace(/-/g, " ");

/** The gallery entry for an admitted `id` (its file `<id>.vrm`, of `bytes`). */
export function entryFor(id, licence, bytes) {
  const credit = licence.credit
    ? licence.vroidHub
      ? `「${licence.name || id}」 by ${licence.author} (VRoid Hub)`
      : `“${licence.name || id}” by ${licence.author}`
    : null;
  return {
    id,
    label: labelFor(id),
    name: licence.name || labelFor(id),
    file: `${id}.vrm`,
    author: licence.author,
    licence: licenceSummary(licence),
    licenceUrl: licence.licenceUrl,
    credit,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    bytes: bytes.length,
  };
}

/** The characters the app ships itself (src-tauri/resources/voice/): never offered again as downloads. */
export function bundledIds() {
  const dir = fileURLToPath(new URL("../src-tauri/resources/voice/", import.meta.url));
  return new Set(
    readdirSync(dir)
      .filter((name) => /\.vrm$/i.test(name))
      .map((name) => name.replace(/\.vrm$/i, "").toLowerCase()),
  );
}

/**
 * The gallery for `files` ({ name, bytes } each): the admitted characters,
 * sorted by id; a refusal line for each other .vrm; and the ones skipped
 * because the app ships them (`bundled`, ids).
 */
export function buildGallery(files, bundled = new Set()) {
  const characters = [];
  const refused = [];
  const skipped = [];
  for (const { name, bytes } of [...files].sort((a, b) => a.name.localeCompare(b.name))) {
    if (!/\.vrm$/i.test(name)) continue;
    const id = basename(name).replace(/\.vrm$/i, "").toLowerCase();
    if (bundled.has(id)) {
      skipped.push(name);
      continue;
    }
    if (!/^[a-z0-9-]{1,64}$/.test(id)) {
      refused.push({ file: name, reason: "its file name is not lowercase letters, digits and dashes" });
      continue;
    }
    let licence;
    try {
      licence = licenceOf(gltfJson(bytes));
    } catch {
      licence = null;
    }
    const why = refusal(id, licence);
    if (why) refused.push({ file: name, reason: why });
    else characters.push(entryFor(id, licence, bytes));
  }
  return { characters, refused, skipped };
}

/** The gallery repository's README: what it is, and each character's author, licence and credit. */
export function readme(characters) {
  const rows = characters.map(
    (c) => `| ${c.label} | ${c.name} | ${c.author} | [licence](${c.licenceUrl}) | ${c.credit ?? "not required"} | \`${c.file}\` |`,
  );
  return [
    "# Watchman characters",
    "",
    "VRoid characters that Watchman's voice mode offers as optional downloads",
    "(Settings › Voice › More characters). Watchman fetches `catalog.json` and",
    "downloads a character only when its owner asks, keeping it only if its",
    "size and SHA-256 match the catalog.",
    "",
    "Every character here is by its own author, under the licence in its own",
    "VRM meta, which allows corporate commercial use and redistribution. Where",
    "the licence asks for credit, the credit below is shown in Watchman.",
    "",
    "| Character | Name | Author | Licence | Credit | File |",
    "| --- | --- | --- | --- | --- | --- |",
    ...rows,
    "",
    "Built by `scripts/voice-characters.mjs` in the Watchman repository.",
    "",
  ].join("\n");
}

function main(argv) {
  const args = [...argv];
  const outAt = args.indexOf("--out");
  const out = outAt >= 0 ? args.splice(outAt, 2)[1] : null;
  const folder = args[0];
  if (!folder || args.length !== 1 || (outAt >= 0 && !out)) {
    console.error("usage: node scripts/voice-characters.mjs <folder of .vrm files> [--out <folder>]");
    process.exit(2);
  }
  const files = readdirSync(folder)
    .filter((name) => /\.vrm$/i.test(name))
    .map((name) => ({ name, bytes: readFileSync(join(folder, name)) }));
  const { characters, refused, skipped } = buildGallery(files, bundledIds());
  for (const name of skipped) console.log(`skipped ${name}: the app ships it (src-tauri/resources/voice/)`);
  for (const c of characters) console.log(`admitted ${c.file}: “${c.name}” by ${c.author}${c.credit ? ` (credit: ${c.credit})` : ""}`);
  for (const r of refused) console.log(`refused ${r.file}: ${r.reason}`);
  if (out) {
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, "catalog.json"), `${JSON.stringify({ characters }, null, 2)}\n`);
    writeFileSync(join(out, "README.md"), readme(characters));
    // For `sha256sum -c SHA256SUMS` before and after the upload.
    writeFileSync(join(out, "SHA256SUMS"), characters.map((c) => `${c.sha256}  ${c.file}\n`).join(""));
    for (const c of characters) copyFileSync(join(folder, files.find((f) => f.name.toLowerCase() === c.file)?.name ?? c.file), join(out, c.file));
    console.log(`wrote ${join(out, "catalog.json")}, README.md, SHA256SUMS and ${characters.length} characters`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main(process.argv.slice(2));
