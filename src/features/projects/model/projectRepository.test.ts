// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

const invoked = vi.hoisted(() => [] as Array<[string, unknown]>);
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: unknown) => {
    invoked.push([command, args]);
    if (command === "project_repo_prepare") return { state: "staged", initialised: true, gitignoreAdded: true, keptOut: [] };
    if (command === "project_repo_commit") return "abc1234";
    if (command === "engine_owner_key") return "k".repeat(64);
    return undefined;
  }),
  isTauri: () => false,
  convertFileSrc: (path: string) => path,
}));
vi.mock("../../memory/model/memoryEngine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../memory/model/memoryEngine")>()),
  engineJson: vi.fn(async () => ({ files: [] })),
  fetchEngine: vi.fn(async () => new Response(JSON.stringify({ files: 1 }), { status: 200 })),
}));

import {
  announce,
  ensureOnce,
  ensureProjectRepository,
  keptOutMessage,
  repositoryBlocker,
  secretMessage,
  type Prepared,
  type RepositoryDeps,
  WAITING_ON_CARD,
} from "./projectRepository";
import { rememberProject } from "./recents";

/*
 * EVERY PROJECT IS A GIT REPOSITORY WITH A FIRST COMMIT, MADE BY WATCHMAN (the owner, 2026-11-22). The git work itself is tested
 * in `src-tauri/src/project_repo.rs` (no git, a git with no commit, a folder inside a repository, an existing .gitignore, large
 * files) and the secret scan in the engine's `commit_secrets_tests.rs`; this tests what the page does between them.
 */

const staged = (over: Partial<Prepared> = {}): Prepared => ({ state: "staged", initialised: false, gitignoreAdded: false, keptOut: [], ...over });

/** What the engine's scan read: each staged file's exact content (engine `api/commit_scan_api.rs`). */
const SCANNED = [{ path: "src/site.ts", blob: "a".repeat(40) }];

/** Deps that record what was done, answering as given. */
function deps(over: Partial<RepositoryDeps> = {}) {
  const calls: string[] = [];
  const all: RepositoryDeps = {
    prepare: async () => {
      calls.push("prepare");
      return staged({ initialised: true, gitignoreAdded: true });
    },
    scan: async () => {
      calls.push("scan");
      return { files: [], staged: SCANNED, found: [] };
    },
    commit: async () => {
      calls.push("commit");
      return "abc1234";
    },
    unstage: async () => {
      calls.push("unstage");
    },
    adopt: async (_cwd, allowSecrets, scanned) => {
      expect(scanned, "exactly the content the scan read is handed to the engine").toEqual(SCANNED);
      calls.push(allowSecrets.length > 0 ? `adopt ${allowSecrets.join(",")}` : "adopt");
      return { asked: false, card: "", files: SCANNED.length };
    },
    ask: async () => {
      calls.push("ask");
      return false;
    },
    hideFound: async (_cwd, found) => {
      calls.push("hideFound");
      return found.map((f) => ({ ...f, name: null, left: "not hidden in this test" }));
    },
    unstageFiles: async () => {
      calls.push("unstageFiles");
    },
    awaitCard: async (token) => {
      calls.push(`wait ${token}`);
      return "approve";
    },
    pause: async () => undefined,
    ...over,
  };
  return { all, calls };
}

describe("a folder that becomes a project is made a repository with a first commit", () => {
  // Fails if a folder with no git is not initialised, scanned, and committed, in that order.
  it("with no git: prepared (init, .gitignore), scanned for secrets, then committed", async () => {
    const d = deps();
    const outcome = await ensureProjectRepository("/work/app", d.all);
    expect(outcome).toEqual({ state: "committed", id: "abc1234", initialised: true, gitignoreAdded: true, keptOut: [] });
    expect(d.calls, "what is staged becomes the owner's starting point before the commit").toEqual(["prepare", "scan", "adopt", "commit"]);
  });

  // Fails if a `.git` with no commit (the Mac's watchman folder) is not given its first commit, or is told it was initialised.
  it("with a .git and no commit: the first commit, without a second init", async () => {
    const d = deps({ prepare: async () => staged() });
    const outcome = await ensureProjectRepository("/work/watchman", d.all);
    expect(outcome).toMatchObject({ state: "committed", initialised: false });
    expect(d.calls).toEqual(["scan", "adopt", "commit"]);
  });

  // Fails if a folder inside another repository is committed or scanned: it is left to that repository.
  it("inside another repository: left to it, nothing scanned or committed", async () => {
    const d = deps({ prepare: async () => ({ state: "insideRepo", initialised: false, gitignoreAdded: false, keptOut: [] }) });
    expect(await ensureProjectRepository("/work/mono/packages/app", d.all)).toEqual({ state: "left-alone", why: "inside-repo" });
    expect(d.calls).toEqual([]);
    expect(repositoryBlocker({ state: "left-alone", why: "inside-repo" }), "Go is not held for it").toBeNull();
  });

  // Fails if a folder that already has a commit is touched.
  it("with a commit already: left exactly as it is", async () => {
    const calls: string[] = [];
    const outcome = await ensureProjectRepository("/work/app", {
      prepare: async () => ({ state: "ready", initialised: false, gitignoreAdded: false, keptOut: [] }),
      scan: async () => {
        calls.push("scan");
        return { files: [], staged: [], found: [] };
      },
      commit: async () => {
        calls.push("commit");
        return "";
      },
      unstage: async () => {
        calls.push("unstage");
      },
      adopt: async () => {
        calls.push("adopt");
        return { asked: false, card: "", files: 0 };
      },
      ask: async () => {
        calls.push("ask");
        return true;
      },
      awaitCard: async () => {
        calls.push("wait");
        return null;
      },
      pause: async () => undefined,
    });
    expect(outcome).toEqual({ state: "ready" });
    expect(calls).toEqual([]);
  });

  // Fails if a secret in the folder is committed without a yes, the proxy is not asked first, the staging is not undone, or the
  // owner is not told which file in plain words.
  it("a secret in the folder is put to the proxy first; refused, the commit is not made, the staging undone and the file named", async () => {
    const asked: Array<[string, string[]]> = [];
    const d = deps({
      scan: async () => ({ files: ["config.env", "keys/server.pem"], staged: SCANNED, found: [] }),
      ask: async (cwd, files) => {
        asked.push([cwd, files]);
        return false;
      },
    });
    const outcome = await ensureProjectRepository("/work/app", d.all);
    expect(outcome.state).toBe("refused");
    expect(asked).toEqual([["/work/app", ["config.env", "keys/server.pem"]]]);
    expect(d.calls, "no commit, and the staging taken back").toEqual(["prepare", "unstage"]);
    const message = (outcome as { message: string }).message;
    expect(message).toContain("The first commit of app was not made");
    expect(message).toContain("config.env, keys/server.pem");
    expect(message).toContain("add the file to .gitignore");
    expect(repositoryBlocker(outcome), "an orchestration's Go is held").toBe(message);
  });

  // The owner, 2026-11-23: only a real secret stops the commit, and then the proxy decides first; the owner is asked on a card
  // only when the proxy cannot. Fails if a yes on that card does not let the commit through.
  it("a secret the proxy (or the owner) lets through is committed", async () => {
    const d = deps({ scan: async () => ({ files: ["fixtures/sample.env"], staged: SCANNED, found: [] }), ask: async () => true });
    const outcome = await ensureProjectRepository("/work/app", d.all);
    expect(outcome).toMatchObject({ state: "committed", id: "abc1234" });
    expect(d.calls, "the approved secret file's staged content is let past the engine's hook, nothing else").toEqual(["prepare", "adopt fixtures/sample.env", "commit"]);
  });

  // The lead, 2026-11-24: the commit passes the engine's pre-commit hook on its merits, never by skipping it. Fails if a commit
  // is made when the engine did not record what is staged as the owner's (the hook would refuse it), or the staging is left.
  it("an engine that does not record the files as the owner's makes no commit and says why", async () => {
    const d = deps({ adopt: async () => Promise.reject(new Error("the memory engine answered 403")) });
    const outcome = await ensureProjectRepository("/work/app", d.all);
    expect(outcome).toMatchObject({ state: "failed" });
    expect((outcome as { message: string }).message).toContain("could not record the files as yours");
    expect(d.calls).toEqual(["prepare", "scan", "unstage"]);
  });

  // THE RUN'S BASELINE (the owner, 2026-11-23, binding: the owner is never asked for routine setup; an imported project left
  // uncommitted made every worker's file an unexpected change and no task could be accepted). Fails if Go does not ask for the
  // baseline, or the baseline is not committed as one with no one asked.
  it("before Go, an imported project's uncommitted files are committed as the baseline, with no one asked", async () => {
    const seen: Array<[string, boolean]> = [];
    const d = deps({
      prepare: async (_cwd, baseline) => {
        seen.push(["prepare", baseline]);
        return staged({ baseline: true });
      },
      commit: async (_cwd, baseline) => {
        seen.push(["commit", baseline]);
        return "def5678";
      },
    });
    const outcome = await ensureProjectRepository("/work/site", d.all, true);
    expect(outcome).toMatchObject({ state: "committed", id: "def5678" });
    expect(seen).toEqual([["prepare", true], ["commit", true]]);
    expect(d.calls).toEqual(["scan", "adopt"]);
    expect(repositoryBlocker(outcome), "Go goes on").toBeNull();
  });

  // The owner, 2026-11-23: a secret is a fix, never a block. Before Go, each secret line the scan found is moved into the
  // project's secret store BEFORE the baseline commit (the code then reads it from the environment), so the key never
  // enters git history; the files are staged again and scanned again, and nobody is asked. What the engine adopts is the
  // SECOND scan's content (the files with the key moved out), never the first's. Fails if the baseline commits a key, asks
  // anyone, blocks Go, or adopts content from before the secret was hidden.
  it("before Go, a secret the scan finds is hidden before the baseline commit, with no one asked", async () => {
    let scans = 0;
    const before = [{ path: "src/config.js", blob: "b".repeat(40) }];
    const d = deps({
      prepare: async () => staged({ baseline: true }),
      scan: async () =>
        scans++ === 0
          ? { files: ["src/config.js"], staged: before, found: [{ file: "src/config.js", line: 1 }] }
          : { files: [], staged: SCANNED, found: [] },
      hideFound: async (_cwd, found) => found.map((f) => ({ ...f, name: "API_KEY", left: null })),
    });
    const outcome = await ensureProjectRepository("/work/site", d.all, true);
    expect(outcome).toMatchObject({ state: "committed", hidden: ["src/config.js:1"] });
    expect(d.calls).toEqual(["adopt", "commit"]);
    expect(scans, "scanned again after hiding").toBe(2);
    expect(repositoryBlocker(outcome), "Go goes on").toBeNull();
  });

  // What cannot be hidden (a YAML config) is the one thing put to the proxy (the owner only if it cannot decide); a no
  // leaves THOSE files out of the baseline, commits the rest, and Go goes on: the intake lists them for the run. The file
  // left out is neither adopted nor allowed as a secret. Fails if a no blocks Go, leaves out more than the files that hold
  // the secret, or hands the engine the left-out file as the owner's or as an approved secret.
  it("before Go, a secret that cannot be hidden is put to the proxy once; a no leaves only its file out and Go goes on", async () => {
    const left: string[][] = [];
    const d = deps({
      prepare: async () => staged({ baseline: true }),
      scan: async () => ({ files: ["app.yaml"], staged: [...SCANNED, { path: "app.yaml", blob: "c".repeat(40) }], found: [{ file: "app.yaml", line: 1 }] }),
      unstageFiles: async (_cwd, files) => {
        left.push([...files]);
      },
    });
    const outcome = await ensureProjectRepository("/work/site", d.all, true);
    expect(outcome).toMatchObject({ state: "committed", secretsLeftOut: ["app.yaml"] });
    expect(left).toEqual([["app.yaml"]]);
    expect(d.calls.filter((c) => c === "ask")).toHaveLength(1);
    expect(d.calls, "adopted with no secret allowed").toContain("adopt");
    expect(d.calls).not.toContain("adopt app.yaml");
    expect(d.calls).not.toContain("unstage");
    expect(repositoryBlocker(outcome), "Go goes on").toBeNull();
  });

  it("says one file with 'looks like it holds', and counts the rest past five", () => {
    expect(secretMessage("/work/app", ["a.env"])).toContain("a.env looks like it holds a secret");
    const many = secretMessage("/work/app", ["1", "2", "3", "4", "5", "6", "7"]);
    expect(many).toContain("1, 2, 3, 4, 5 and 2 more");
    expect(many).toContain("look like they hold");
  });

  // Fails if a scan that could not run lets the commit through: the engine being down must never mean an unchecked commit.
  it("a check for secrets that could not run makes no commit and says why", async () => {
    const d = deps({ scan: async () => Promise.reject(new Error("the memory engine is not answering")) });
    const outcome = await ensureProjectRepository("/work/app", d.all);
    expect(outcome).toMatchObject({ state: "failed" });
    expect((outcome as { message: string }).message).toContain("the check for secrets could not run");
    expect(d.calls).toEqual(["prepare", "unstage"]);
  });

  // Fails if a git that cannot commit (no identity) leaves the project staged, or hides what to do.
  it("a commit git refuses leaves nothing staged and says what to do", async () => {
    const why = "Git does not know who you are on this computer yet, so it cannot make the first commit. Set your name and email once.";
    const d = deps({ commit: async () => Promise.reject(new Error(why)) });
    const outcome = await ensureProjectRepository("/work/app", d.all);
    expect(outcome).toEqual({ state: "failed", message: `The commit of app was not made: ${why}` });
    expect(d.calls).toEqual(["prepare", "scan", "adopt", "unstage"]);
    expect(repositoryBlocker(outcome)).toContain(why);
  });

  // EVERY QUESTION TO THE OWNER IS A POPUP CARD (the owner, 2026-11-24: the Go question showed only in the lead's chat), AND
  // GO GOES ON BY ITSELF (the lead, 2026-11-24). With no recorded start the engine adopts nothing and asks the owner on its
  // card; Go says only that it is waiting, waits for the answer on that card, and then commits: after a yes once the engine
  // shows the files taken, after a no straight away (the hook judges them). Fails if the question is written anywhere but
  // the card, Go commits before the answer, waits for nothing, or stops instead of going on.
  it.each([
    ["approve", ["prepare", "scan", "adopt", "wait card-1", "adopt", "adopt", "commit"]],
    ["dismiss", ["prepare", "scan", "adopt", "wait card-1", "commit"]],
  ])("files no start records are the owner's card; Go waits for the answer (%s) and goes on by itself", async (verb, expected) => {
    let adopts = 0;
    const d = deps({
      adopt: async () => {
        d.calls.push("adopt");
        adopts += 1;
        // The first call raises the card; after a yes the engine shows the files taken once it has recorded it.
        if (adopts === 1) return { asked: true, card: "card-1", files: 0 };
        return adopts === 2 ? { asked: false, card: "", files: 0 } : { asked: false, card: "", files: SCANNED.length };
      },
      awaitCard: async (token) => {
        d.calls.push(`wait ${token}`);
        return verb;
      },
    });
    const told: string[] = [];
    const outcome = await ensureProjectRepository("/work/site", d.all, true, (message) => told.push(message));
    expect(outcome).toMatchObject({ state: "committed" });
    expect(d.calls).toEqual(expected);
    expect(told, "only the wait is said, never the question").toEqual([WAITING_ON_CARD]);
    expect(WAITING_ON_CARD).toBe("Waiting for your answer on the card");
  });

  // Fails if no answer within the wait commits anything, or leaves the staging behind.
  it("no answer on the card commits nothing and says so", async () => {
    const d = deps({
      adopt: async () => {
        d.calls.push("adopt");
        return { asked: true, card: "card-1", files: 0 };
      },
      awaitCard: async () => null,
    });
    const outcome = await ensureProjectRepository("/work/site", d.all, true);
    expect(outcome).toMatchObject({ state: "failed" });
    expect((outcome as { message: string }).message).toContain("No answer came on the card");
    expect(d.calls).toEqual(["prepare", "scan", "adopt", "unstage"]);
  });

  it("a folder that could not be prepared, or an app that gave no answer, is a failure in words, never a crash", async () => {
    const down = await ensureProjectRepository("/work/app", deps({ prepare: async () => Promise.reject(new Error("git is not installed")) }).all);
    expect(down).toMatchObject({ state: "failed" });
    expect((down as { message: string }).message).toContain("git is not installed");
    const nothing = await ensureProjectRepository("/work/app", deps({ prepare: async () => undefined as unknown as Prepared }).all);
    expect(nothing).toMatchObject({ state: "failed" });
    expect((nothing as { message: string }).message).toContain("the app gave no answer");
  });

  // Fails if very large files left out are not passed on to be told to the owner.
  it("passes on the large files that were left out", async () => {
    const d = deps({ prepare: async () => staged({ keptOut: ["dataset.bin", "video.mov"] }) });
    const outcome = await ensureProjectRepository("/work/app", d.all);
    expect(outcome).toMatchObject({ state: "committed", keptOut: ["dataset.bin", "video.mov"] });
    expect(keptOutMessage(["dataset.bin", "video.mov"])).toBe("Files of 10 MB or more are not put in a first commit: dataset.bin, video.mov. They stay in the folder, and are not in git.");
  });

  // Fails if two opens of one folder at once make the commit twice.
  it("runs once per folder at a time", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((go) => (release = go));
    const committed: string[] = [];
    const d = deps({
      commit: async () => {
        committed.push("commit");
        await gate;
        return "abc1234";
      },
    });
    const first = ensureOnce("/work/once", d.all);
    const second = ensureOnce("/work/once", d.all);
    release();
    expect(await first).toEqual(await second);
    expect(committed).toHaveLength(1);
  });
});

describe("what the owner is told", () => {
  const say = () => ({ error: vi.fn(), info: vi.fn() });

  // Fails if a secret or a failure is not an error card, said once, or a quiet success makes noise.
  it("a secret and a failure are errors, said once; large files are information; a plain success is silent", () => {
    const s = say();
    const refused = { state: "refused" as const, files: ["a.env"], message: "The first commit of app was not made: a.env looks like it holds a secret." };
    announce("/work/told", refused, s);
    announce("/work/told", refused, s);
    expect(s.error).toHaveBeenCalledTimes(1);
    expect(s.error.mock.calls[0]![1]).toBe("A secret stopped the first commit");
    announce("/work/told", { state: "failed", message: "Git is not installed." }, s);
    expect(s.error).toHaveBeenCalledTimes(2);
    announce("/work/told", { state: "committed", id: "x", initialised: true, gitignoreAdded: true, keptOut: ["a.bin"] }, s);
    expect(s.info).toHaveBeenCalledTimes(1);
    announce("/work/told", { state: "committed", id: "x", initialised: true, gitignoreAdded: true, keptOut: [] }, s);
    announce("/work/told", { state: "ready" }, s);
    announce("/work/told", { state: "left-alone", why: "inside-repo" }, s);
    expect(s.error).toHaveBeenCalledTimes(2);
    expect(s.info).toHaveBeenCalledTimes(1);
  });
});

describe("every folder that becomes a project", () => {
  beforeEach(() => {
    invoked.length = 0;
    localStorage.clear();
  });

  // Fails if adding or opening a project does not make it ready by itself.
  it("is made ready by itself when it is remembered as a project", async () => {
    rememberProject("/Users/me/Projects/new-app");
    await vi.waitFor(() =>
      expect(invoked.map(([command]) => command)).toEqual([
        "project_repo_prepare",
        "engine_owner_key",
        "project_repo_commit",
        "project_secrets_import_env",
      ]),
    );
    expect(invoked[0]![1]).toEqual({ cwd: "/Users/me/Projects/new-app", baseline: false });
  });

  // Fails if a place that is never a project (the home, `~`, the root) is made a repository.
  it("is never asked of a place that is no project", async () => {
    rememberProject("~");
    rememberProject("/");
    await new Promise((done) => setTimeout(done, 20));
    expect(invoked).toEqual([]);
  });
});
