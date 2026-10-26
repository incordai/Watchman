import { expect, it } from "vitest";
import { tabCopy, type Tab } from "./TitleBar";

function tab(project: string, title: string): Tab {
  return {
    id: `${project}-${title}`,
    project,
    title,
    more: [],
    sessionCount: 1,
    harnesses: ["claude"],
    busyHarnesses: [],
    files: [],
  };
}

// The bar shows every project's tabs (`App.tsx` `deckProjectTabs`), so a tab
// of another project says whose it is on its second line.
it("names the tab's project when the bar holds more than one", () => {
  const copy = tabCopy(tab("Betting", "Backend move"), { showProject: true });
  expect(copy.headline).toBe("Backend move");
  expect(copy.meta.startsWith("Betting")).toBe(true);
});

it("keeps one project's tabs as they were", () => {
  expect(tabCopy(tab("incord-code", "Local work")).meta).toBe("");
  expect(tabCopy(tab("incord-code", "Local work"), { showProject: false }).meta).toBe("");
});
