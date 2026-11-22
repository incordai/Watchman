// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import {
  checkLinkName,
  lanLink,
  linkNameFor,
  localLink,
  RESERVED_LINK_NAMES,
  saveSiteLink,
  siteLinkOf,
  siteLinks,
  takenLinkNames,
  uniqueLinkName,
} from "./projectSiteLinks";

beforeEach(() => localStorage.clear());

describe("the link name of a project", () => {
  it("is the folder's name made link-safe", () => {
    expect(linkNameFor("D:\\Projects\\Recipe Box")).toBe("recipe-box");
    expect(linkNameFor("/Users/ana/Desktop/My_Cool.App")).toBe("my-cool-app");
    expect(linkNameFor("/work/Café Münster")).toBe("cafe-munster");
    expect(linkNameFor("/work/--Edge  Case--/")).toBe("edge-case");
    expect(linkNameFor("/work/" + "a".repeat(80)).length).toBe(40);
  });

  it("is never empty and never a reserved word", () => {
    expect(linkNameFor("/work/日本語")).toBe("project");
    expect(linkNameFor("/work/___")).toBe("project");
    for (const name of ["localhost", "api", "www", "admin", "watchman"]) {
      expect(RESERVED_LINK_NAMES.has(name)).toBe(true);
      expect(linkNameFor(`/work/${name}`)).toBe(`${name}-site`);
    }
  });

  it("gets a number when another project already has the name", () => {
    const taken = { blog: "/work/blog" };
    expect(uniqueLinkName("/other/blog", taken)).toBe("blog-2");
    expect(uniqueLinkName("/work/blog", taken)).toBe("blog");
    expect(uniqueLinkName("/other/blog", { ...taken, "blog-2": "/third/blog" })).toBe("blog-3");
  });
});

describe("a name the owner chooses", () => {
  const taken = { shop: "/work/shop" };

  it("is accepted when it is link-safe, free and not reserved, and lowercased", () => {
    expect(checkLinkName("  My-Shop  ", "/work/store", taken)).toEqual({ ok: true, name: "my-shop" });
    expect(checkLinkName("shop", "/work/shop", taken)).toEqual({ ok: true, name: "shop" });
  });

  it("is refused when it is empty, not link-safe, too long, or starts or ends with a hyphen", () => {
    for (const bad of ["", "   ", "my shop", "shop!", "-shop", "shop-", "a".repeat(41), "café"]) {
      const result = checkLinkName(bad, "/work/store", taken);
      expect(result.ok, bad).toBe(false);
    }
    expect(checkLinkName("", "/f", {})).toMatchObject({ error: "Type a name for the link." });
    expect(checkLinkName("my shop", "/f", {})).toMatchObject({ error: expect.stringContaining("lowercase letters, numbers and hyphens") });
  });

  it("is refused when it is reserved, in plain words", () => {
    expect(checkLinkName("localhost", "/work/store", taken)).toEqual({ ok: false, error: '"localhost" is kept for something else. Choose another name.' });
    expect(checkLinkName("API", "/work/store", taken).ok).toBe(false);
  });

  it("is refused when another project has it, saying which", () => {
    expect(checkLinkName("shop", "/work/store", taken)).toEqual({ ok: false, error: '"shop" is already the link of shop. Choose another name.' });
  });
});

describe("the names kept for each project", () => {
  it("keeps the owner's name and last port per folder, and lists every name in use", () => {
    expect(siteLinkOf("/work/Recipe Box")).toEqual({ name: "recipe-box" });
    saveSiteLink("/work/Recipe Box", { name: "recipes", port: 5173 });
    expect(siteLinkOf("/work/Recipe Box/")).toEqual({ name: "recipes", port: 5173 });
    expect(takenLinkNames()).toEqual({ recipes: "/work/Recipe Box" });
    // Another folder with the default name is told apart from a taken one.
    saveSiteLink("/work/blog", { name: "blog" });
    expect(siteLinkOf("/other/blog")).toEqual({ name: "blog-2" });
  });

  it("survives a storage that holds nonsense or refuses", () => {
    localStorage.setItem("watchman.project-sites", "not json");
    expect(siteLinkOf("/work/blog")).toEqual({ name: "blog" });
    localStorage.setItem("watchman.project-sites", JSON.stringify({ x: 3, y: { name: 4 } }));
    expect(takenLinkNames()).toEqual({});
  });
});

describe("the two links of a running site", () => {
  it("is a name that a browser sends to this computer, and an address a phone on the Wi-Fi can use", () => {
    expect(localLink("recipe-box", 5173)).toBe("http://recipe-box.localhost:5173/");
    expect(lanLink("192.168.1.20", 5173)).toBe("http://192.168.1.20:5173/");
  });

  it("gives the phone's link, ready, when the site listens on the network", () => {
    const links = siteLinks({ name: "recipe-box", port: 5173, lanAddress: "192.168.1.20", network: true, networkCommand: null });
    expect(links).toMatchObject({
      local: "http://recipe-box.localhost:5173/",
      phone: "http://192.168.1.20:5173/",
      phoneReady: true,
    });
    expect(links.phoneNote).toContain("same Wi-Fi");
  });

  it("tells the owner, plainly, that a localhost-only site cannot be opened from a phone, and how to start it so it can", () => {
    const links = siteLinks({
      name: "recipe-box",
      port: 5173,
      lanAddress: "192.168.1.20",
      network: false,
      networkCommand: "npm run dev -- --host",
    });
    expect(links.phoneReady).toBe(false);
    expect(links.phoneNote).toBe(
      "This site answers only on this computer right now, so a phone cannot open it. Restart it so it listens on the network: npm run dev -- --host",
    );
    const unknown = siteLinks({ name: "a", port: 1, lanAddress: "10.0.0.2", network: false, networkCommand: null });
    expect(unknown.phoneNote).toContain("--host 0.0.0.0");
  });

  it("says there is no phone link when this computer has no Wi-Fi address", () => {
    const links = siteLinks({ name: "a", port: 5173, lanAddress: null, network: true, networkCommand: null });
    expect(links.phone).toBeNull();
    expect(links.phoneReady).toBe(false);
    expect(links.phoneNote).toContain("could not find this computer's address on your Wi-Fi");
  });
});
