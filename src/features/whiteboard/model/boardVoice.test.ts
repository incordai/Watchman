// The voice character on the whiteboard (the owner, 2026-11-17: "the character with voice in hands-free is also
// visible on the whiteboard"): while hands-free speaks for a chat in Whiteboard mode, Watchman tells the board page
// what is being said and by whom; the page shows the character with the words.
import { describe, expect, it, vi } from "vitest";
import { boardVoiceTarget, characterName, createBoardVoice, mirrorWanted } from "./boardVoice";

const BOARD = "http://127.0.0.1:47830/#t=SECRETtoken1234567&wm=1&theme=dark&glass=1";

describe("where the board takes the voice", () => {
  it("is the board's own /api/voice with its token, for a board link only", () => {
    expect(boardVoiceTarget(BOARD)).toEqual({ endpoint: "http://127.0.0.1:47830/api/voice", token: "SECRETtoken1234567" });
    expect(boardVoiceTarget("https://example.com/#t=abc&wm=1")).toBeNull();
    expect(boardVoiceTarget("http://127.0.0.1:47830/#wm=1")).toBeNull();
    expect(boardVoiceTarget("http://127.0.0.1:47830/#t=abc")).toBeNull();
  });
});

describe("the character's name", () => {
  it("is the built-in one's, a downloaded one's from its file, or none for the blob", () => {
    expect(characterName({ kind: "vroid", character: "" })).toBe("Rin");
    expect(characterName({ kind: "vroid", character: "/Users/r/voice-characters/sora-red.vrm" })).toBe("Sora Red");
    expect(characterName({ kind: "vroid", character: "C:\\chars\\aoi.vrm" })).toBe("Aoi");
    expect(characterName({ kind: "blob", character: "" })).toBe("");
  });
});

describe("when the board shows the voice", () => {
  it("only in hands-free voice mode, for a chat in Whiteboard mode, with a board shown", () => {
    expect(mirrorWanted({ voiceOpen: true, whiteboard: true, board: BOARD })).toBe(true);
    expect(mirrorWanted({ voiceOpen: false, whiteboard: true, board: BOARD })).toBe(false);
    expect(mirrorWanted({ voiceOpen: true, whiteboard: false, board: BOARD })).toBe(false);
    expect(mirrorWanted({ voiceOpen: true, whiteboard: true, board: null })).toBe(false);
  });
});

describe("what the board is sent", () => {
  it("each new sentence and the stop, the picture once per character, nothing twice", async () => {
    const posted: { url: string; init: RequestInit }[] = [];
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      posted.push({ url, init });
      return new Response("{}", { status: 200 });
    });
    const voice = createBoardVoice({ fetch });
    const who = { name: "Rin", picture: "data:image/webp;base64,AAAA" };
    await voice.update(BOARD, { speaking: true, text: "The roots are two and three.", ...who });
    await voice.update(BOARD, { speaking: true, text: "The roots are two and three.", ...who });
    await voice.update(BOARD, { speaking: true, text: "Check: four minus ten plus six is zero.", ...who });
    await voice.update(BOARD, { speaking: false, text: "", ...who });
    const bodies = posted.map((p) => JSON.parse(String(p.init.body)));
    expect(bodies).toEqual([
      { speaking: true, text: "The roots are two and three.", name: "Rin", picture: "data:image/webp;base64,AAAA" },
      { speaking: true, text: "Check: four minus ten plus six is zero.", name: "Rin" },
      { speaking: false, text: "", name: "Rin" },
    ]);
    for (const { url, init } of posted) {
      expect(url).toBe("http://127.0.0.1:47830/api/voice");
      expect(init.method).toBe("POST");
      expect((init.headers as Record<string, string>)["x-board-token"]).toBe("SECRETtoken1234567");
      expect((init.headers as Record<string, string>)["content-type"]).toBe("application/json");
    }
  });

  it("sends the picture again to a new board, and gives up quietly when the board does not answer", async () => {
    const fetch = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    const voice = createBoardVoice({ fetch });
    await expect(voice.update(BOARD, { speaking: true, text: "Hello.", name: "Rin", picture: "data:image/png;base64,AA" })).resolves.toBe(false);
    const ok = vi.fn(async () => new Response("{}", { status: 200 }));
    const again = createBoardVoice({ fetch: ok });
    await again.update(BOARD, { speaking: true, text: "One.", name: "Rin", picture: "data:image/png;base64,AA" });
    await again.update("http://127.0.0.1:47999/#t=OTHERtoken12345678&wm=1", { speaking: true, text: "One.", name: "Rin", picture: "data:image/png;base64,AA" });
    expect(JSON.parse(String((ok.mock.calls[1] as unknown as [string, RequestInit])[1].body)).picture).toBe("data:image/png;base64,AA");
  });

  it("cuts a long sentence and leaves out a picture that is not a small image", async () => {
    const fetch = vi.fn(async () => new Response("{}", { status: 200 }));
    const voice = createBoardVoice({ fetch });
    await voice.update(BOARD, { speaking: true, text: "x".repeat(900), name: "Rin", picture: "https://example.com/a.png" });
    const body = JSON.parse(String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body.text.length).toBeLessThanOrEqual(400);
    expect(body.picture).toBeUndefined();
  });
});
