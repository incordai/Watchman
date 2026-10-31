import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { creditFor, downloadedCharacters, type OfferedCharacter } from "./characterDownloads";

/*
 * The list of characters Settings › Voice offers (src-tauri/voice-characters.json,
 * which the Rust side compiles in and downloads from; voice_characters.rs has
 * the size and hash check, and its own tests of it).
 */
type Listed = Omit<OfferedCharacter, "path">;
const list = JSON.parse(readFileSync(join(process.cwd(), "src-tauri", "voice-characters.json"), "utf8")) as {
  base: string;
  characters: Listed[];
};

describe("the downloadable characters", () => {
  it("are exactly the seven the owner licensed, with no sora-yellow and no sana", () => {
    expect(list.characters.map((c) => c.id)).toEqual(["anubis", "aoi", "hana", "himari", "mei", "sora-red", "yui"]);
    const ids = list.characters.map((c) => c.id);
    expect(ids).not.toContain("sora-yellow");
    expect(ids).not.toContain("sana");
    expect(list.characters.map((c) => [c.name, c.author])).toEqual([
      ["AnubisTheAnimeBat", "anubis"],
      ["School Uniform Girls - Summer", "なおしま（7a04m）"],
      ["知らん女2024", "奈落ゆい"],
      ["Girl D", "なおしま（7a04m）"],
      ["ペパーミントドレス", "mochi"],
      ["LadyDeigo220218", "Atsukommx"],
      ["Girl C", "なおしま（7a04m）"],
    ]);
  });

  it("hana carries its credit, as its licence asks; the rest need none", () => {
    const hana = list.characters.find((c) => c.id === "hana")!;
    expect(hana.credit).toBe("「知らん女2024」 by 奈落ゆい (VRoid Hub)");
    expect(hana.licenceUrl).toContain("credit=necessary");
    for (const c of list.characters.filter((c) => c.id !== "hana")) {
      expect(c.credit, c.id).toBeNull();
      expect(c.licenceUrl, c.id).toContain("credit=unnecessary");
    }
  });

  it("each names its licence, may be redistributed, and has a file, size and sha256 to check", () => {
    expect(list.base).toBe("https://incord.ai/dl/watchman/characters/");
    for (const c of list.characters) {
      expect(c.licenceUrl, c.id).toMatch(/^https:\/\/hub\.vroid\.com\/license\?/);
      expect(c.licenceUrl, c.id).toContain("redistribution=allow");
      expect(c.licence.length, c.id).toBeGreaterThan(10);
      expect(c.file).toBe(`${c.id}.vrm`);
      expect(c.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(c.bytes).toBeGreaterThan(1_000_000);
    }
  });

  it("offers the downloaded ones as characters, with the credit of the one chosen", () => {
    const offered: OfferedCharacter[] = list.characters.map((c) => ({ ...c, path: c.id === "hana" || c.id === "mei" ? `/data/${c.file}` : null }));
    expect(downloadedCharacters(offered)).toEqual([
      { path: "/data/hana.vrm", label: "Hana" },
      { path: "/data/mei.vrm", label: "Mei" },
    ]);
    expect(creditFor(offered, "/data/hana.vrm")).toBe("「知らん女2024」 by 奈落ゆい (VRoid Hub)");
    expect(creditFor(offered, "/data/mei.vrm")).toBeNull();
    expect(creditFor(offered, "")).toBeNull();
    expect(downloadedCharacters(null)).toEqual([]);
  });
});
