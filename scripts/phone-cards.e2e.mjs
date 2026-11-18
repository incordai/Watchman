// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// The notification cards on the phone and tablet web client, in a real
// browser: WebKit (Safari's engine) with Playwright's iPhone and iPad device
// descriptors, touch on, tapped with the touchscreen. The app is the real one
// (`npm run dev`'s Vite server, started here), with the desktop it talks to
// faked over its WebSocket (`platform/web/bridge.ts`): what the desktop and its
// memory engine answer is set per test.
//
// Run: node --test scripts/phone-cards.e2e.mjs
// It needs Playwright and its WebKit (not a project dependency): set
// WATCHMAN_PLAYWRIGHT to a folder whose node_modules holds `playwright`
// (e.g. an `npx playwright` cache folder) when it is not resolvable from here.
//
// Covers `app/mobile/desktopApprovals.ts` (Allow on a turn the desktop runs).

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { createServer } from "vite";

const root = resolve(import.meta.dirname, "..");
const require = createRequire(
  process.env.WATCHMAN_PLAYWRIGHT ? join(process.env.WATCHMAN_PLAYWRIGHT, "resolve-from-here.js") : import.meta.url,
);
const { webkit, devices } = require("playwright");

/** Playwright has no iPad (gen 9); gen 7 is the same 810×1080 screen. */
const IPAD = "iPad (gen 7)";
const SCREENS = [
  { name: "iPhone 15", device: "iPhone 15" },
  { name: "iPad upright", device: IPAD },
  { name: "iPad sideways", device: `${IPAD} landscape` },
];

let server;
let base;
let browser;

before(async () => {
  server = await createServer({
    root,
    configFile: join(root, "vite.config.ts"),
    cacheDir: join(tmpdir(), "watchman-e2e-vite"),
    logLevel: "error",
    server: { port: 1531, strictPort: false, hmr: false },
  });
  await server.listen();
  base = server.resolvedUrls.local[0];
  browser = await webkit.launch();
  // A cold Vite server transforms the app and optimizes its dependencies on
  // the first load (reloading the page once it has): done here, once, so no
  // test's time limit pays for it.
  const warm = await openApp(SCREENS[0], {}, { warmUp: true });
  await warm.close();
});

after(async () => {
  await browser?.close();
  await server?.close();
});

const CWD = "D:/Projects/demo";
const SESSION_ID = "s-approval-1";

/** A session the desktop is running, its turn waiting on an Edit approval (the window's request 7). */
function desktopSession() {
  const now = Date.now();
  const summary = {
    id: SESSION_ID, cwd: CWD, harness: "claude", model: "claude-opus", runtimeMode: "approval",
    title: "Fix the login form", providerSessionId: "p-1", createdAt: now - 60_000, updatedAt: now,
  };
  const edit = {
    id: "b2", role: "tool",
    tool: { callId: "c1", title: "Edit src/login.tsx", kind: "edit", status: "pending", detail: "src/login.tsx\n" + "- old\n+ new\n".repeat(20) },
  };
  return { summary, record: { ...summary, modelSettings: {}, blocks: [{ id: "b1", role: "user", text: "Fix the login form" }, edit] }, edit };
}

/** An engine decision card waiting on the owner (`ownerConsole.ts` parseCard). */
function decisionCard(n = 1) {
  const now = Math.floor(Date.now() / 1000);
  return {
    token: `tok-${n}`, item_id: `item-${n}`, title: n === 1 ? "Allow-always: git commit" : `Allow-always: git commit ${n}`,
    detail: "git commit -m \"Fix\"", severity: 3, source: "guard", project: CWD,
    created_at: now - 50 + n, expires_at: now + 600, wait_until: now + 600, questions: [],
  };
}

/**
 * The app on `screen`, its desktop faked: `cards` the engine's pending
 * decision cards, `withSession` the desktop's running session in the project.
 * Returns the page and what the app asked of the desktop.
 */
async function openApp(screen, { cards = [], withSession = false } = {}, { warmUp = false } = {}) {
  const descriptor = screen.device ? devices[screen.device] : screen.context;
  assert.ok(descriptor, `Playwright knows no device "${screen.device}"`);
  const context = await browser.newContext({ ...descriptor });
  await context.addInitScript((cwd) => {
    localStorage.setItem("watchman.web.deviceToken", "e2e-token");
    localStorage.setItem("watchman.phoneSetup.closed", "1");
    localStorage.setItem("watchman.recentProjects", JSON.stringify([{ path: cwd, openedAt: Date.now() }]));
  }, CWD);
  const page = await context.newPage();
  const desk = { calls: [], answers: [], decided: [], socket: null, cards };
  const { summary, record } = desktopSession();
  await page.routeWebSocket((url) => url.pathname === "/" && url.search === "", (ws) => {
    desk.socket = ws;
    ws.onMessage((raw) => {
      const msg = JSON.parse(String(raw));
      desk.calls.push(msg.method);
      let result = /\.(list|live|branches|projectFiles|githubRepositories)$/.test(msg.method) ? [] : null;
      if (msg.method === "worktrees.list") result = { worktrees: [] };
      if (withSession && msg.method === "sessions.list") result = [summary];
      if (withSession && (msg.method === "sessions.getTail" || msg.method === "sessions.get")) result = record;
      if (msg.method === "sessions.answerApproval") desk.answers.push(msg.params);
      if (msg.method === "engine.request") {
        const { path, bodyBase64 } = msg.params;
        let body = "{}";
        if (path.startsWith("/v1/owner/pending")) body = JSON.stringify(desk.cards);
        if (path.startsWith("/v1/owner/decide")) {
          desk.decided.push(JSON.parse(Buffer.from(bodyBase64 ?? "", "base64").toString()));
          desk.cards = [];
          body = JSON.stringify({ ok: true, result: "ok" });
        }
        result = { status: 200, contentType: "application/json", bodyBase64: Buffer.from(body).toString("base64") };
      }
      ws.send(JSON.stringify({ id: msg.id, ok: true, result }));
    });
  });
  await page.goto(base, { waitUntil: "commit" });
  const phone = screen.phone !== false;
  // The phone's footer menu, or the desktop's footer.
  await page.waitForSelector(phone ? "nav[aria-label=Watchman]" : "[data-usage-footer]", {
    timeout: warmUp ? 600_000 : 60_000,
  });
  assert.equal(
    await page.evaluate(() => document.documentElement.classList.contains("is-phone")),
    phone,
    phone ? "the phone app is on" : "the desktop layout is on",
  );
  return { page, desk, close: () => context.close() };
}

/**
 * A finger on `locator`'s centre (a click on the desktop): in the page's CSS
 * pixels, as the screen's (the phone's UI scale zooms the viewport,
 * `uiScale.ts` applyPhoneScale). Fails when something else is on top there.
 */
async function tap(page, locator) {
  await locator.waitFor({ state: "visible", timeout: 15_000 });
  // Where it settles: a card that just arrived is laid out over a frame or two
  // (the stack measures the room above the message box, then scrolls to it).
  // Something still on top of it after that is a failure.
  let x = 0;
  let y = 0;
  let onTop = false;
  for (const deadline = Date.now() + 2_000; !onTop && Date.now() < deadline; ) {
    const box = await locator.boundingBox();
    x = box.x + box.width / 2;
    y = box.y + box.height / 2;
    onTop = await locator.evaluate(
      (element, point) => element.contains(document.elementFromPoint(point.x, point.y)),
      { x, y },
    );
    if (!onTop) await page.waitForTimeout(100);
  }
  assert.ok(onTop, "nothing covers what is tapped");
  if (!(await page.evaluate(() => document.documentElement.classList.contains("is-phone")))) {
    await page.mouse.click(x, y);
    return;
  }
  const zoom = await page.evaluate(() => window.visualViewport?.scale ?? 1);
  await page.touchscreen.tap(x * zoom, y * zoom);
}

/** Opens the desktop's session from the session list (the phone's drawer), as the owner does. */
async function openDesktopSession(page) {
  if (await page.evaluate(() => document.documentElement.classList.contains("is-phone"))) {
    await tap(page, page.getByRole("button", { name: "Menu", exact: true }).first());
  }
  await tap(page, page.getByText("Fix the login form").first());
}

/** Where `locator` is, in the page's CSS pixels. */
async function rectOf(locator) {
  return locator.evaluate((element) => {
    const { top, bottom, left, right } = element.getBoundingClientRect();
    return { top, bottom, left, right };
  });
}

/** The desktop streams its running turn: the Edit now waits on request 7 (`sessionStream.ts`). */
function streamApproval(desk, approval) {
  const { edit } = desktopSession();
  desk.socket.send(JSON.stringify({
    subscription: "sessions",
    event: "watchman:session-stream",
    payload: { sessionId: SESSION_ID, blocks: [{ ...edit, approval }] },
  }));
}

/** Less than this is the layout's rounding, not an overlap (edges that touch). */
const SUBPIXEL = 0.5;

/** Every pair of `boxes` that overlap, by name; none when they lie apart. */
function overlaps(boxes) {
  const names = Object.keys(boxes);
  const found = [];
  for (const [i, a] of names.entries()) {
    for (const b of names.slice(i + 1)) {
      const x = boxes[a];
      const y = boxes[b];
      const across = Math.min(x.right, y.right) - Math.max(x.left, y.left);
      const down = Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top);
      if (across > SUBPIXEL && down > SUBPIXEL) found.push(`${a}/${b}`);
    }
  }
  return found;
}

/** The phone footer's box, and the visible message box's when the page has one. */
async function floors(page) {
  const footer = await rectOf(page.locator("nav[aria-label=Watchman]"));
  const composers = page.locator("[data-composer]");
  for (let i = 0; i < (await composers.count()); i++) {
    const box = await rectOf(composers.nth(i));
    if (box.bottom > box.top) return { footer, composer: box };
  }
  return { footer };
}

/** The desktop layout, in a desktop browser window (`app/shell/NoticeStack.tsx`). */
const DESKTOP = { name: "desktop", context: { viewport: { width: 1440, height: 900 } }, phone: false };

test("desktop: approvals and decision cards share one stack at the bottom right, above the message box", async () => {
  const { page, desk, close } = await openApp(DESKTOP, { cards: [decisionCard()], withSession: true });
  try {
    await openDesktopSession(page);
    await page.getByText("Edit", { exact: true }).first().waitFor({ timeout: 15_000 });
    streamApproval(desk, { requestId: 7 });
    const allow = page.getByRole("button", { name: "Allow", exact: true });
    const approve = page.getByRole("button", { name: "Approve", exact: true });
    await allow.waitFor({ timeout: 15_000 });
    await approve.waitFor({ timeout: 15_000 });
    // Every notice on the page is in the one stack.
    assert.ok(
      await page.evaluate(() => {
        const stack = document.querySelector("[data-notice-stack]");
        return !!stack && [...document.querySelectorAll("[data-notice]")].every((notice) => stack.contains(notice));
      }),
      "every notice is in the stack",
    );
    const width = await page.evaluate(() => window.innerWidth);
    const approval = await rectOf(allow.locator("xpath=ancestor::article[1]"));
    const decision = await rectOf(approve.locator("xpath=ancestor::article[1]"));
    const composer = await rectOf(page.locator("[data-composer]").first());
    for (const [name, card] of [["approval", approval], ["decision", decision]]) {
      assert.ok(card.right <= width && card.right >= width - 24, `the ${name} card is at the right edge (${card.right} of ${width})`);
      assert.ok(card.bottom <= composer.top, `the ${name} card is above the message box (${card.bottom} > ${composer.top})`);
    }
    // Stacked: the approval right over the decision card, which sits on the message box,
    // both inside the stack's own box (laid out by it, not placed on their own).
    assert.ok(approval.bottom <= decision.top, `approval ${approval.bottom} over decision ${decision.top}`);
    assert.ok(decision.top - approval.bottom <= 24, `approval right over decision (${decision.top - approval.bottom}px apart)`);
    const stack = await rectOf(page.locator("[data-notice-stack]"));
    for (const [name, card] of [["approval", approval], ["decision", decision]]) {
      assert.ok(
        card.top >= stack.top - 1 && card.bottom <= stack.bottom + 1,
        `the ${name} card lies in the stack (${card.top}-${card.bottom} in ${stack.top}-${stack.bottom})`,
      );
    }
    assert.ok(composer.top - decision.bottom <= 24, `the stack ends right over the message box (${composer.top - decision.bottom}px)`);
    // The message box's send button, at its bottom right, is not covered.
    const send = await page.evaluate(
      (box) => !!document.elementFromPoint(box.right - 24, box.bottom - 20)?.closest("[data-composer]"),
      composer,
    );
    assert.ok(send, "the message box's bottom right is uncovered");
    // And they still answer: this is a browser, so its Allow goes to the desktop's window.
    await tap(page, allow);
    await page.waitForTimeout(300);
    assert.deepEqual(desk.answers, [{ sessionId: SESSION_ID, requestId: 7, decision: "allow" }]);
  } finally {
    await close();
  }
});

for (const screen of SCREENS) {
  test(`${screen.name}: Allow on the desktop's turn reaches the desktop`, async () => {
    const { page, desk, close } = await openApp(screen, { withSession: true });
    try {
      await openDesktopSession(page);
      await page.getByText("Edit", { exact: true }).first().waitFor({ timeout: 15_000 });
      streamApproval(desk, { requestId: 7 });
      // On screen at once: nothing to open first.
      const allow = page.getByRole("button", { name: "Allow", exact: true });
      await tap(page, allow);
      await page.waitForTimeout(500);
      assert.deepEqual(desk.answers, [{ sessionId: SESSION_ID, requestId: 7, decision: "allow" }]);
      // The window answers it; its turn streams on, and the card goes.
      streamApproval(desk, { requestId: 7, decided: "allow" });
      await allow.waitFor({ state: "detached", timeout: 5_000 });
    } finally {
      await close();
    }
  });

  test(`${screen.name}: Approve on a decision card reaches the engine`, async () => {
    const { page, desk, close } = await openApp(screen, { cards: [decisionCard()] });
    try {
      await page.waitForFunction(() => document.querySelector("[data-notice]"), null, { timeout: 15_000 });
      await tap(page, page.getByRole("button", { name: "Approve", exact: true }));
      await page.waitForTimeout(500);
      assert.deepEqual(desk.decided, [{ token: "tok-1", verb: "approve", note: "", pin: "" }]);
    } finally {
      await close();
    }
  });

  test(`${screen.name}: a card floats over a session, the chat and settings at once, clear of the message box and footer`, async () => {
    const { page, desk, close } = await openApp(screen, { cards: [decisionCard()] });
    try {
      assert.equal(await page.getByRole("button", { name: /^Notifications/ }).count(), 0, "no tray to open");
      const approve = page.getByRole("button", { name: "Approve", exact: true });
      const card = approve.locator("xpath=ancestor::article[1]");
      const pages = [
        ["session", null],
        ["chat", ["AGENTS", "Chat"]],
        ["settings", ["MORE", "Settings"]],
      ];
      for (const [name, route] of pages) {
        if (route) {
          await tap(page, page.locator("nav[aria-label=Watchman] button", { hasText: route[0] }));
          await tap(page, page.getByRole("menuitem", { name: route[1], exact: true }));
        }
        await approve.waitFor({ state: "visible", timeout: 15_000 });
        await page.waitForTimeout(300);
        const height = await page.evaluate(() => window.innerHeight);
        // What shows of the stack (it scrolls when the cards outgrow the room
        // above the message box), and the card's answers, inside it.
        const stack = await rectOf(page.locator("[data-notice-stack]"));
        const answers = await rectOf(approve);
        const box = await rectOf(card);
        assert.ok(stack.top >= 0 && stack.bottom <= height, `${name}: the stack is on screen (${stack.top}-${stack.bottom} of ${height})`);
        assert.ok(box.bottom > stack.top && box.top < stack.bottom, `${name}: the card shows in the stack`);
        assert.ok(
          answers.top >= stack.top && answers.bottom <= stack.bottom,
          `${name}: the card's answers show (${answers.top}-${answers.bottom} in ${stack.top}-${stack.bottom})`,
        );
        const clear = overlaps({ stack, ...(await floors(page)) }).filter((pair) => pair.startsWith("stack/"));
        assert.deepEqual(clear, [], `${name}: the cards cover neither the message box nor the footer`);
      }
      await tap(page, approve);
      await page.waitForTimeout(500);
      assert.deepEqual(desk.decided, [{ token: "tok-1", verb: "approve", note: "", pin: "" }]);
    } finally {
      await close();
    }
  });

  for (const count of [1, 5]) {
    test(`${screen.name}: ${count} minimized card${count > 1 ? "s" : ""} wait in a strip of their own between the message box and the footer`, async () => {
      const cards = Array.from({ length: count }, (_, i) => decisionCard(i + 1));
      const { page, close } = await openApp(screen, { cards });
      try {
        const stack = page.locator("[data-notice-stack]");
        for (let i = 0; i < count; i++) {
          await tap(page, stack.getByRole("button", { name: "Minimize", exact: true }).first());
        }
        await stack.getByRole("button", { name: "Approve", exact: true }).first().waitFor({ state: "detached", timeout: 5_000 });
        const strip = page.locator(".phone-chip-strip");
        await strip.getByRole("button").first().waitFor({ timeout: 5_000 });
        await page.waitForTimeout(300);
        const boxes = { strip: await rectOf(strip), ...(await floors(page)) };
        assert.ok(boxes.composer, "the page has its message box");
        assert.deepEqual(overlaps(boxes), [], `strip, message box and footer lie apart: ${JSON.stringify(boxes)}`);
        assert.ok(
          boxes.composer.bottom <= boxes.strip.top + SUBPIXEL && boxes.strip.bottom <= boxes.footer.top + SUBPIXEL,
          "the strip sits between them",
        );
        // The message box still takes a message.
        const field = page.locator("[data-composer] textarea").first();
        await tap(page, field);
        await page.keyboard.type("still works");
        assert.equal(await field.inputValue(), "still works");
      } finally {
        await close();
      }
    });
  }
}
