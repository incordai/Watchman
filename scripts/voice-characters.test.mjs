// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// Run by `npm run test:scripts`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { buildGallery, bundledIds, licenceOf, gltfJson, readme } from "./voice-characters.mjs";

/** A binary glTF holding only `json`, as a .vrm's first chunk does. */
function glb(json) {
  const body = Buffer.from(JSON.stringify(json), "utf8");
  const padded = Buffer.concat([body, Buffer.alloc((4 - (body.length % 4)) % 4, 0x20)]);
  const head = Buffer.alloc(20);
  head.write("glTF", 0, "ascii");
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(20 + padded.length, 8);
  head.writeUInt32LE(padded.length, 12);
  head.write("JSON", 16, "ascii");
  return Buffer.concat([head, padded]);
}

const vroid = (terms) =>
  "https://hub.vroid.com/license?" +
  new URLSearchParams({
    allowed_to_use_user: "everyone",
    corporate_commercial_use: "allow",
    credit: "unnecessary",
    modification: "allow",
    personal_commercial_use: "profit",
    redistribution: "allow",
    sexual_expression: "disallow",
    violent_expression: "disallow",
    version: "1",
    ...terms,
  });

const v0 = (title, author, url) =>
  glb({ asset: { version: "2.0" }, extensions: { VRM: { meta: { title, author, licenseName: "Other", commercialUssageName: "Allow", otherLicenseUrl: url } } } });

test("admits a character only with corporate commercial use and redistribution, and credit with an author", () => {
  const files = [
    { name: "ok.vrm", bytes: v0("Ok", "Ann", vroid({})) },
    { name: "private.vrm", bytes: v0("Private", "Ann", vroid({ corporate_commercial_use: "disallow" })) },
    { name: "kept.vrm", bytes: v0("Kept", "Ann", vroid({ redistribution: "disallow" })) },
    { name: "credited.vrm", bytes: v0("Credited", "Bea", vroid({ credit: "necessary" })) },
    { name: "nameless.vrm", bytes: v0("", "  ", vroid({ credit: "necessary" })) },
    { name: "unknown.vrm", bytes: v0("Unknown", "Ann", "") },
    { name: "notes.txt", bytes: Buffer.from("not a character") },
    { name: "broken.vrm", bytes: Buffer.from("not a glb") },
  ];
  const { characters, refused } = buildGallery(files);
  assert.deepEqual(characters.map((c) => c.id), ["credited", "ok"]);
  assert.deepEqual(Object.fromEntries(refused.map((r) => [r.file, r.reason])), {
    "broken.vrm": "it has no VRM meta",
    "kept.vrm": "its licence forbids redistribution",
    "nameless.vrm": "its licence requires credit but it names no author",
    "private.vrm": "its licence does not allow corporate commercial use",
    "unknown.vrm": "its licence terms can't be read from its meta",
  });
  const credited = characters.find((c) => c.id === "credited");
  assert.equal(credited.credit, "「Credited」 by Bea (VRoid Hub)");
  assert.equal(credited.licence, "Commercial use, redistribution and modification allowed; credit required; no sexual or violent expression.");
  const ok = characters.find((c) => c.id === "ok");
  assert.equal(ok.credit, null);
  assert.equal(ok.sha256, createHash("sha256").update(files[0].bytes).digest("hex"));
  assert.equal(ok.bytes, files[0].bytes.length);
  assert.equal(ok.file, "ok.vrm");
  assert.match(ok.licenceUrl, /^https:\/\/hub\.vroid\.com\/license\?/);
});

test("reads VRM 1.0 metas too", () => {
  const meta = (extra) =>
    licenceOf(
      gltfJson(
        glb({
          extensions: {
            VRMC_vrm: {
              meta: { name: "New", authors: ["Cy", "Di"], licenseUrl: "https://vrm.dev/licenses/1.0/", commercialUsage: "corporation", allowRedistribution: true, creditNotation: "required", ...extra },
            },
          },
        }),
      ),
    );
  assert.equal(meta({}).author, "Cy, Di");
  assert.equal(buildGallery([{ name: "new.vrm", bytes: glb({ extensions: { VRMC_vrm: { meta: { name: "New", authors: ["Cy"], licenseUrl: "https://vrm.dev/licenses/1.0/", commercialUsage: "personalProfit", allowRedistribution: true } } } }) }]).refused[0].reason, "its licence does not allow corporate commercial use");
});

test("never offers sora-yellow or sana, nor what the app ships", () => {
  const good = v0("Fine", "Ann", vroid({}));
  const { characters, refused, skipped } = buildGallery(
    [
      { name: "sora-yellow.vrm", bytes: good },
      { name: "sana.vrm", bytes: good },
      { name: "kira.vrm", bytes: good },
    ],
    new Set(["kira"]),
  );
  assert.deepEqual(characters, []);
  assert.deepEqual(refused.map((r) => r.reason), ["the owner said never to offer it", "the owner said never to offer it"]);
  assert.deepEqual(skipped, ["kira.vrm"]);
  assert.ok(bundledIds().has("kira"), "kira ships in src-tauri/resources/voice/");
  assert.ok(!bundledIds().has("rin"), "rin is a gallery download since 2026-11-19, not shipped");
});

test("the README names each character's author, licence and credit", () => {
  const { characters } = buildGallery([{ name: "hana.vrm", bytes: v0("知らん女2024", "奈落ゆい", vroid({ credit: "necessary" })) }]);
  const text = readme(characters);
  assert.match(text, /\| Hana \| 知らん女2024 \| 奈落ゆい \| \[licence\]\(https:\/\/hub\.vroid\.com\/license\?/);
  assert.match(text, /「知らん女2024」 by 奈落ゆい \(VRoid Hub\)/);
});

// The owner's own folder, where it is (this machine): exactly the eight, Rin among them since Kira ships instead.
const OWNER_FOLDER = "D:/animations/default";
test("the owner's character folder gives exactly the eight, refusing sora-yellow and sana for their licences", { skip: !existsSync(OWNER_FOLDER) && "the owner's folder isn't on this machine" }, () => {
  const files = readdirSync(OWNER_FOLDER)
    .filter((name) => name.endsWith(".vrm"))
    .map((name) => ({ name, bytes: readFileSync(join(OWNER_FOLDER, name)) }));
  const { characters, refused, skipped } = buildGallery(files, bundledIds());
  assert.deepEqual(characters.map((c) => c.id), ["anubis", "aoi", "hana", "himari", "mei", "rin", "sora-red", "yui"]);
  assert.deepEqual(refused, [
    { file: "sana.vrm", reason: "its licence requires credit but it names no author" },
    { file: "sora-yellow.vrm", reason: "its licence forbids redistribution" },
  ]);
  assert.deepEqual(skipped, []);
  assert.equal(characters.find((c) => c.id === "hana").credit, "「知らん女2024」 by 奈落ゆい (VRoid Hub)");
  for (const c of characters) if (c.id !== "hana") assert.equal(c.credit, null, c.id);
});
