import { describe, expect, it } from "vitest";
import { proxyProjects } from "./chatTarget";

const config = (...projects: string[]) =>
  ({ briefs: projects.map((project) => ({ project })) }) as unknown as Parameters<typeof proxyProjects>[0];

describe("proxy chat targets", () => {
  it("lists each briefed project once, in the engine's order", () => {
    expect(proxyProjects(config("D:\\work\\zeta", "C:/code/alpha", "D:\\work\\zeta"))).toEqual([
      "D:\\work\\zeta",
      "C:/code/alpha",
    ]);
  });

  it("skips a brief with no folder", () => {
    expect(proxyProjects(config("", "  ", "D:\\one"))).toEqual(["D:\\one"]);
  });
});
