// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// Watchman Browser: the page bar and design mode.
//
// Runs before the page's own scripts in every top-level document of the
// browser window. The page gets no IPC: Watchman reads a picked element back
// by evaluating `window.__watchmanDesign.take()` from Rust. Everything here is
// built with DOM calls (no innerHTML) inside a closed shadow root, so a strict
// CSP or Trusted Types page still shows the bar, and page code can't reach it.
(function (test) {
  "use strict";
  if (window.top !== window || window.__watchmanDesign) return;

  // A browser tab has Watchman's own bar (BrowserTabView.tsx) and turns this
  // to false (browser.rs `design_script`); the browser window keeps this bar.
  var SHOW_BAR = true;
  // The element picker's controls, set once the page is mounted: `pick`
  // (toggle picking, reopening a minimised picker first), `show`, `minimise`
  // and `state`. A tab's bar reaches them through `__watchmanDesign`
  // (tabs.rs `go_script`); Rust polls `picker()` for the state
  // (browser.rs `ensure_poller`) and puts a minimised picker back after each
  // page load. Minimised, the window's bar collapses in place to a small pill
  // holding the same button, now the restore (the window), or the picker
  // leaves the page and its icon in the tab's own bar (BrowserTabView.tsx)
  // brings it back: never gone with no way back.
  var picker = null;
  // Watchman's own element in the page (the bar or the picker's pill), so a picture an agent
  // asks for can be taken without it: `chrome(false)` hides it, `chrome(true)` shows it again.
  var chromeHost = null;

  var MAX = {
    text: 400,
    html: 6000,
    selector: 700,
    path: 900,
    classes: 20,
    attr: 300,
    components: 6,
  };
  var STYLES = [
    "display", "position", "width", "height", "margin", "padding", "color",
    "background-color", "border", "border-radius", "font-family", "font-size",
    "font-weight", "line-height", "text-align", "z-index",
  ];
  var ATTRIBUTES = [
    "id", "role", "aria-label", "name", "type", "href", "src", "alt",
    "placeholder", "title", "for", "data-testid",
  ];
  var SECRET_ATTRIBUTE = /token|secret|passw|auth|session|csrf|api[-_]?key|credential/i;

  // Captured before the page runs, so page code can't swap them out.
  var doc = document;
  var elementFromPoint = doc.elementFromPoint.bind(doc);
  var computed = window.getComputedStyle.bind(window);
  var cssEscape = window.CSS && CSS.escape ? CSS.escape.bind(CSS) : function (s) { return s; };
  var stringify = JSON.stringify;
  var round = Math.round;
  var isFiniteNumber = Number.isFinite;

  // A native webview picture leaves out the mouse. Keep its last trusted page
  // position, and let a shortcut capture while the user points at the issue.
  // Topic: browser screenshots
  var screenshotPointer = null;
  var screenshotRequested = false;
  if (!SHOW_BAR) {
    window.addEventListener("pointermove", function (event) {
      if (event.isTrusted && event.pointerType === "mouse") {
        screenshotPointer = { x: event.clientX, y: event.clientY };
      }
    }, { capture: true, passive: true });
    window.addEventListener("keydown", function (event) {
      if (event.isTrusted && event.altKey && event.shiftKey && !event.ctrlKey &&
          !event.metaKey && event.code === "KeyS" && !event.repeat) {
        event.preventDefault();
        event.stopImmediatePropagation();
        screenshotRequested = true;
      }
    }, true);
  }

  function whole(value) {
    var n = round(value);
    return isFiniteNumber(n) ? n : 0;
  }

  // What an agent's browser.read numbered (agent.rs), for browser.click and
  // browser.type to find by number. Kept here, out of the page's reach.
  var refs = [];
  var query = doc.querySelector.bind(doc);
  var queryAll = doc.querySelectorAll.bind(doc);
  var INTERACTIVE =
    "a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=checkbox]," +
    "[role=tab],[role=menuitem],[contenteditable=''],[contenteditable=true]";
  // The native setters, captured before page code could wrap them; setting
  // through them is what frameworks such as React notice as typing.
  var valueSetters = {
    INPUT: Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value"),
    TEXTAREA: Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value"),
  };
  var PageEvent = window.Event;
  // The pointer's own event kinds, captured before page code could replace them (`pointer`).
  var PointerEv = window.PointerEvent || window.MouseEvent;
  var MouseEv = window.MouseEvent;

  var CONTROLS = "input,select,textarea,button";

  // The control a <label> is for: its `for`, else the one inside it.
  function controlOf(label) {
    var id = label.getAttribute("for");
    var target = id ? doc.getElementById(id) : label.querySelector(CONTROLS);
    return target && target !== label && target.matches && target.matches(CONTROLS) ? target : null;
  }

  // The text of the <label> a form control has (by `for`, or around it), "" when none.
  function labelText(el) {
    var label = el.labels && el.labels.length ? el.labels[0] : null;
    if (!label && el.id) label = query("label[for=\"" + cssEscape(el.id) + "\"]");
    if (!label && el.closest) label = el.closest("label");
    return label ? squash(label.textContent) : "";
  }

  // A form control is named by its label first (what a person reads beside it),
  // then its placeholder: the placeholder is only a hint inside the field.
  function nameOf(el) {
    var field = el.tagName === "INPUT" || el.tagName === "SELECT" || el.tagName === "TEXTAREA";
    var text =
      el.getAttribute("aria-label") ||
      (field ? labelText(el) : "") ||
      (el.tagName === "INPUT" ? el.getAttribute("placeholder") || el.getAttribute("name") : "") ||
      el.innerText ||
      el.getAttribute("title") ||
      el.getAttribute("alt") ||
      "";
    return clamp(String(text).replace(/\s+/g, " ").trim(), 100);
  }

  // The page as an agent reads it: its address, title, text and numbered
  // controls. Rust bounds all of it again (agent.rs `read_page`).
  function readPage() {
    refs = [];
    var elements = [];
    var all = queryAll(INTERACTIVE);
    for (var i = 0; i < all.length && elements.length < 300; i++) {
      var el = all[i];
      var rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0 || el.disabled) continue;
      refs.push(el);
      // Role and box with every control, so an agent needs no pick per element.
      var item = { ref: refs.length, tag: el.tagName.toLowerCase(), name: nameOf(el), rect: box(el) };
      var role = roleOf(el);
      if (role) item.role = clamp(role, 40);
      if (el.tagName === "INPUT") item.type = clamp(el.type, 40);
      if (el.tagName === "A") item.href = withoutQuery(el.getAttribute("href"));
      elements.push(item);
    }
    var body = doc.body;
    return {
      url: withoutQuery(location.href),
      title: clamp(doc.title, 300),
      text: clamp(body ? (body.innerText || "").replace(/\n{3,}/g, "\n\n") : "", 20000),
      elements: elements,
    };
  }

  var MAX_SCAN = 4000;
  var MAX_CANDIDATES = 8;
  var MAX_REFS = 2000;
  var SKIPPED = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|HEAD|META|LINK|TITLE)$/;
  var IMPLICIT_ROLES = {
    BUTTON: "button", SELECT: "combobox", TEXTAREA: "textbox", IMG: "img", NAV: "navigation",
    MAIN: "main", HEADER: "banner", FOOTER: "contentinfo", FORM: "form", UL: "list", OL: "list",
    LI: "listitem", TABLE: "table", H1: "heading", H2: "heading", H3: "heading", H4: "heading",
    H5: "heading", H6: "heading", DIALOG: "dialog", SUMMARY: "button", ASIDE: "complementary",
  };
  var INPUT_ROLES = {
    button: "button", submit: "button", reset: "button", image: "button", checkbox: "checkbox",
    radio: "radio", range: "slider", search: "searchbox", number: "spinbutton",
  };

  function squash(text) {
    return String(text == null ? "" : text).replace(/\s+/g, " ").trim();
  }

  function box(el) {
    var r = el.getBoundingClientRect();
    return { x: whole(r.left), y: whole(r.top), width: whole(r.width), height: whole(r.height) };
  }

  // Drawn and not hidden: what a person could point at.
  function isShown(el) {
    var r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    var style = computed(el);
    return style.visibility !== "hidden" && style.display !== "none";
  }

  function roleOf(el) {
    var explicit = el.getAttribute("role");
    if (explicit) return explicit.trim().split(/\s+/)[0].toLowerCase();
    var tag = el.tagName;
    if (tag === "INPUT") {
      var type = (el.getAttribute("type") || "text").toLowerCase();
      return type === "hidden" ? null : INPUT_ROLES[type] || "textbox";
    }
    if (tag === "A") return el.hasAttribute("href") ? "link" : null;
    return IMPLICIT_ROLES[tag] || null;
  }

  function labelledByText(el) {
    var by = el.getAttribute("aria-labelledby");
    if (!by) return null;
    var parts = [];
    var ids = by.split(/\s+/);
    for (var i = 0; i < ids.length; i++) {
      var named = ids[i] ? doc.getElementById(ids[i]) : null;
      if (named) parts.push(squash(named.textContent));
    }
    return parts.length ? parts.join(" ") : null;
  }

  function controlFallbackName(el) {
    var tag = el.tagName;
    var labelled = tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" ? labelText(el) : "";
    if (labelled) return labelled;
    if (tag === "INPUT" || tag === "TEXTAREA") {
      var own = el.getAttribute("placeholder") || el.getAttribute("name") || el.getAttribute("title");
      if (own) return squash(own);
    }
    return null;
  }

  // The name a screen reader would give: the label attributes first, then an
  // input's own label or placeholder, then what the element shows.
  function accessibleName(el) {
    var label = el.getAttribute("aria-label");
    if (label) return squash(label);
    var by = labelledByText(el);
    if (by !== null) return by;
    if (el.labels && el.labels.length) return squash(el.labels[0].textContent);
    var control = controlFallbackName(el);
    if (control !== null) return control;
    if (el.tagName === "IMG") return squash(el.getAttribute("alt") || el.getAttribute("title"));
    return squash(el.innerText || el.textContent || el.getAttribute("title"));
  }

  // The innermost shown elements whose text is `wanted` exactly, else the
  // ones whose text contains it (any case); a match inside a control is the
  // control. The cheap length bound keeps a big page from costing seconds.
  function byText(wanted) {
    var want = squash(wanted);
    var lower = want.toLowerCase();
    var all = queryAll("body *");
    var exact = [];
    var partial = [];
    for (var i = 0; i < all.length && i < MAX_SCAN; i++) {
      var el = all[i];
      if (SKIPPED.test(el.tagName)) continue;
      var raw = el.textContent || "";
      if (raw.length > want.length + 1000) continue;
      var text = squash(raw);
      if (text === want) exact.push(el);
      else if (text.toLowerCase().indexOf(lower) !== -1) partial.push(el);
    }
    var found = innermostShown(exact);
    return found.length ? found : innermostShown(partial);
  }

  function innermostShown(list) {
    var kept = [];
    var capped = list.slice(0, 200);
    for (var i = 0; i < capped.length; i++) {
      var el = capped[i];
      var hasInner = false;
      for (var j = 0; j < capped.length && !hasInner; j++) {
        hasInner = capped[j] !== el && el.contains(capped[j]);
      }
      if (hasInner || !isShown(el)) continue;
      var control = el.closest ? el.closest(INTERACTIVE) : null;
      var chosen = control && isShown(control) ? control : el;
      // A label's text names the field it is for: the field is what is clicked or typed into.
      if (chosen.tagName === "LABEL") {
        var labelled = controlOf(chosen);
        if (labelled && isShown(labelled)) chosen = labelled;
      }
      if (kept.indexOf(chosen) === -1) kept.push(chosen);
    }
    return kept;
  }

  function byRole(role, name) {
    var wantRole = String(role).trim().toLowerCase();
    var want = squash(name).toLowerCase();
    var all = queryAll("body *");
    var exact = [];
    var partial = [];
    for (var i = 0; i < all.length && i < MAX_SCAN; i++) {
      var el = all[i];
      if (SKIPPED.test(el.tagName) || roleOf(el) !== wantRole || !isShown(el)) continue;
      var got = accessibleName(el).toLowerCase();
      if (got === want) exact.push(el);
      else if (got.indexOf(want) !== -1) partial.push(el);
    }
    return exact.length ? exact : partial;
  }

  // Several elements fit: they get numbers (as a read does), so the next call
  // can name one of them, and are listed instead of one being guessed.
  function candidates(list) {
    if (refs.length > MAX_REFS) refs = [];
    var out = [];
    for (var i = 0; i < list.length && i < MAX_CANDIDATES; i++) {
      refs.push(list[i]);
      out.push({
        ref: refs.length,
        tag: list[i].tagName.toLowerCase(),
        text: clamp(squash(list[i].innerText || list[i].textContent), 80),
        rect: box(list[i]),
      });
    }
    return { count: list.length, candidates: out };
  }

  // The element a browser command means: a number from the last read or the
  // candidates of an earlier call, a CSS selector, its visible text, or its
  // role and name. One of `el`, `error` or `ambiguous` comes back.
  function locate(ref, selector, by) {
    if (typeof ref === "number") {
      var held = refs[ref - 1];
      return held && held.isConnected ? { el: held } : { error: "No such element; read the page again." };
    }
    if (typeof selector === "string" && selector) {
      try {
        var hit = query(selector);
        return hit ? { el: hit } : { error: "No such element; nothing matches that selector." };
      } catch (e) {
        return { error: "No such element; that is not a valid selector." };
      }
    }
    var text = by && typeof by.text === "string" ? by.text : "";
    var role = by && typeof by.role === "string" ? by.role : "";
    var name = by && typeof by.name === "string" ? by.name : "";
    if (squash(text) || (role && squash(name))) {
      var found = squash(text) ? byText(text) : byRole(role, name);
      if (found.length === 0) return { error: "No such element; nothing visible has that text, or that role and name." };
      return found.length === 1 ? { el: found[0] } : { ambiguous: candidates(found) };
    }
    return { error: "No such element; give a ref, a selector, its text, or a role and name." };
  }

  // Console messages and errors since this document loaded, for browser.look and
  // browser.console. Kept here (the script runs before the page's own), bounded,
  // and handed over as one string. Page code could print anything, so it is
  // data to read, and anything that looks like a credential's value is hidden.
  var MAX_LOG = 50;
  var logged = [];
  var dropped = 0;
  var LOG_SECRET = /((?:token|secret|passw\w*|api[-_]?key|authorization|bearer|credential)\w*["']?\s*[:=]\s*["']?)[^\s"',;]+/gi;

  function record(level, text) {
    var line = clamp(String(text).replace(LOG_SECRET, "$1[hidden]"), 300);
    if (logged.length >= MAX_LOG) {
      logged.shift();
      dropped++;
    }
    logged.push({ level: level, text: line });
  }

  function formatArg(arg) {
    try {
      if (typeof arg === "string") return arg;
      if (arg instanceof Error) return arg.name + ": " + arg.message;
      var json = stringify(arg);
      return typeof json === "string" ? json : String(arg);
    } catch (e) {
      return "[unprintable]";
    }
  }

  function watchConsole() {
    var levels = ["error", "warn"];
    for (var i = 0; i < levels.length; i++) {
      (function (level) {
        var original = window.console && window.console[level];
        if (typeof original !== "function") return;
        window.console[level] = function () {
          try {
            record(level, Array.prototype.map.call(arguments, formatArg).join(" "));
          } catch (e) {
            // A message that cannot be read is dropped; the page's own call goes on.
          }
          return original.apply(this, arguments);
        };
      })(levels[i]);
    }
    window.addEventListener("error", function (event) {
      var target = event.target;
      if (target && target !== window && target.tagName) {
        var source = target.currentSrc || target.src || target.href || "";
        record("error", "Failed to load <" + target.tagName.toLowerCase() + "> " + withoutQuery(source));
      } else {
        var place = event.filename ? " (" + withoutQuery(event.filename) + ":" + (event.lineno || 0) + ")" : "";
        record("exception", String(event.message || "Script error") + place);
      }
    }, true);
    window.addEventListener("unhandledrejection", function (event) {
      var reason = event.reason;
      record("exception", "Unhandled promise rejection: " + formatArg(reason && reason.message ? reason.message : reason));
    });
  }

  // When the page last changed after its load: a counter that moves once the
  // page's DOM has been quiet for a moment. A dev server's hot update swaps
  // code in place without a reload, so the poller (browser.rs `ensure_poller`)
  // reads this to know the page changed after an agent's edit. One observer,
  // one timer, no work per mutation beyond setting a flag.
  var changes = 0;
  var changeTimer = 0;
  function watchChanges() {
    if (typeof window.MutationObserver !== "function") return;
    var settle = function () {
      changeTimer = 0;
      changes++;
    };
    // The document itself, which exists from the first line of the page, before
    // its root element does.
    new window.MutationObserver(function () {
      if (changeTimer) clearTimeout(changeTimer);
      changeTimer = setTimeout(settle, 300);
    }).observe(doc, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["href", "src", "class", "style"],
    });
  }

  // Whether what a browser.wait or browser.look waits for is there: a shown
  // element for a selector, or the text anywhere in the page's visible text.
  function present(selector, text) {
    if (typeof selector === "string" && selector) {
      try {
        var el = query(selector);
        return !!el && isShown(el);
      } catch (e) {
        return false;
      }
    }
    if (typeof text === "string" && text && doc.body) {
      return squash(doc.body.innerText || doc.body.textContent).toLowerCase().indexOf(squash(text).toLowerCase()) !== -1;
    }
    return false;
  }

  // Where the element or the rectangle is, once scrolled into view, for a
  // picture of just that part: in the page's own coordinates (what a DevTools
  // clip takes) and in the viewport's (what a crop of the viewport picture
  // takes), with the sizes both are cut to.
  // `keep`: leave the page where it is (the picture of what the owner just picked,
  // which is under their pointer, must not scroll their page).
  function regionOf(ref, selector, by, rect, keep) {
    var view;
    if (rect && typeof rect === "object") {
      var x = Number(rect.x);
      var y = Number(rect.y);
      var w = Number(rect.width);
      var h = Number(rect.height);
      if (![x, y, w, h].every(isFiniteNumber) || w <= 0 || h <= 0) return { error: "That rectangle has no size." };
      if (!keep) window.scrollTo({ left: Math.max(0, x - 16), top: Math.max(0, y - 16), behavior: "instant" });
      view = { x: x - window.scrollX, y: y - window.scrollY, width: w, height: h };
    } else {
      var found = locate(ref, selector, by);
      if (!found.el) return found;
      if (!found.el.isConnected) return { error: "No such element; read the page again." };
      if (!keep && found.el.scrollIntoView) {
        found.el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
      }
      var r = found.el.getBoundingClientRect();
      view = { x: r.left, y: r.top, width: r.width, height: r.height };
    }
    var root = doc.documentElement;
    var body = doc.body;
    return {
      view: view,
      page: { x: view.x + window.scrollX, y: view.y + window.scrollY, width: view.width, height: view.height },
      viewport: { width: whole(window.innerWidth), height: whole(window.innerHeight) },
      document: {
        width: whole(Math.max(root.scrollWidth, body ? body.scrollWidth : 0)),
        height: whole(Math.max(root.scrollHeight, body ? body.scrollHeight : 0)),
      },
    };
  }

  // Whether the last browser.click started leaving this document. It keeps
  // answering "complete" until the next one commits, so the picture after a
  // click asks this (snapshot.rs `STAMP_QUESTION`). Listening only for an agent's
  // click leaves the owner's own browsing alone.
  var leaving = false;
  var listen = window.addEventListener.bind(window);
  function markLeaving() {
    leaving = true;
  }

  // The answer of a command that could not tell which element was meant: the
  // candidates, for the agent to choose from, never a guess.
  var AMBIGUOUS = "ambiguous:";

  function act(ref, selector, text, by) {
    var found = locate(ref, selector, by);
    if (found.ambiguous) return AMBIGUOUS + stringify(found.ambiguous);
    var el = found.el;
    if (!el || !el.isConnected) return found.error || "No such element; read the page again.";
    if (el.scrollIntoView) el.scrollIntoView({ block: "center" });
    if (el.focus) el.focus();
    if (text == null) {
      leaving = false;
      listen("beforeunload", markLeaving, { capture: true, once: true });
      el.click();
      return "ok";
    }
    var setter = valueSetters[el.tagName];
    if (setter && setter.set) {
      setter.set.call(el, String(text));
    } else if (el.isContentEditable) {
      el.textContent = String(text);
    } else {
      return "That element takes no text.";
    }
    el.dispatchEvent(new PageEvent("input", { bubbles: true }));
    el.dispatchEvent(new PageEvent("change", { bubbles: true }));
    return "ok";
  }

  // The pointer an agent plays a page with (agent.rs `run_pointer`): where it is pressed, moved and
  // released, as the page's own pointer and mouse events, for what answers neither a click nor typing
  // (a canvas, a slider, a board). `held` is the element the press began on, until the release.
  var held = null;

  // Where a step points, in the page's view: the middle of an element (scrolled into view first), or
  // the point it names. One of `at`, `error` or `ambiguous` comes back.
  function pointerAt(step) {
    if (typeof step.x === "number" && typeof step.y === "number" && isFiniteNumber(step.x) && isFiniteNumber(step.y)) {
      var hit = elementFromPoint(step.x, step.y);
      return hit ? { x: step.x, y: step.y, el: hit } : { error: "That point is outside the page's view; scroll, or name a point inside it." };
    }
    var found = locate(step.ref, step.selector, step.by);
    if (found.ambiguous) return { ambiguous: found.ambiguous };
    var el = found.el;
    if (!el || !el.isConnected) return { error: found.error || "No such element; read the page again." };
    if (el.scrollIntoView) el.scrollIntoView({ block: "center", inline: "center" });
    var r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return { error: "That element has no size on screen." };
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, el: el };
  }

  // One pointer event of `kind` at (x, y) on `el`, as a real mouse sends it: the pointer event
  // and then the mouse event of the same name.
  function sendPointer(kind, el, x, y, buttons) {
    var init = {
      bubbles: true, cancelable: true, composed: true, view: window,
      clientX: x, clientY: y, screenX: x, screenY: y,
      button: 0, buttons: buttons,
    };
    var pointerInit = {
      pointerId: 1, pointerType: "mouse", isPrimary: true, width: 1, height: 1,
      pressure: buttons ? 0.5 : 0,
    };
    for (var key in init) pointerInit[key] = init[key];
    el.dispatchEvent(new PointerEv("pointer" + kind, pointerInit));
    el.dispatchEvent(new MouseEv("mouse" + kind, init));
  }

  // Where the next event goes: the element that holds the pointer (a page captured it), else what is
  // under it, else the element the press began on.
  function pointerTarget(spot) {
    if (held && held.hasPointerCapture && held.hasPointerCapture(1)) return held;
    return spot.el || held;
  }

  function pointerStep(step) {
    step = step || {};
    var spot = pointerAt(step);
    if (spot.ambiguous) return { ambiguous: spot.ambiguous };
    if (spot.error) return { error: spot.error };
    var done = { ok: true, x: whole(spot.x), y: whole(spot.y), target: describe(spot.el) };
    var type = step.type;
    if (type === "where") return done;
    if (type === "down") {
      held = spot.el;
      if (spot.el.focus) spot.el.focus();
      sendPointer("down", spot.el, spot.x, spot.y, 1);
    } else if (type === "move") {
      sendPointer("move", pointerTarget(spot), spot.x, spot.y, held ? 1 : 0);
    } else if (type === "up") {
      var target = pointerTarget(spot);
      sendPointer("up", target, spot.x, spot.y, 0);
      // A press and a release on the same element are a click, as a mouse makes one.
      if (held && target === held) {
        held.dispatchEvent(new MouseEv("click", {
          bubbles: true, cancelable: true, composed: true, view: window,
          clientX: spot.x, clientY: spot.y, screenX: spot.x, screenY: spot.y, button: 0, buttons: 0,
        }));
      }
      held = null;
    } else {
      return { error: "Not a pointer step: down, move, up." };
    }
    return done;
  }

  // The latest pick, as JSON, until Rust takes it. One variable, written only
  // by a trusted click: nothing the page patches (Array.prototype.push, say)
  // can add to it.
  var pending = null;

  function clamp(value, max) {
    var text = String(value == null ? "" : value);
    return text.length > max ? text.slice(0, max) + "…" : text;
  }

  function withoutQuery(raw) {
    try {
      var url = new URL(raw, location.href);
      return url.origin + url.pathname;
    } catch (e) {
      return "";
    }
  }

  function selectorFor(el) {
    if (el.id && doc.querySelectorAll("#" + cssEscape(el.id)).length === 1) {
      return "#" + cssEscape(el.id);
    }
    var parts = [];
    var node = el;
    for (var depth = 0; node && node.nodeType === 1 && depth < 8; depth++) {
      var tag = node.tagName.toLowerCase();
      if (node.id && doc.querySelectorAll("#" + cssEscape(node.id)).length === 1) {
        parts.unshift("#" + cssEscape(node.id));
        break;
      }
      if (tag === "html" || tag === "body") {
        parts.unshift(tag);
        break;
      }
      var index = 1;
      for (var sib = node.previousElementSibling; sib; sib = sib.previousElementSibling) {
        if (sib.tagName === node.tagName) index++;
      }
      parts.unshift(tag + ":nth-of-type(" + index + ")");
      node = node.parentElement;
    }
    return clamp(parts.join(" > "), MAX.selector);
  }

  function describe(node) {
    var name = node.tagName.toLowerCase();
    if (node.id) return name + "#" + node.id;
    var cls = typeof node.className === "string" ? node.className.trim().split(/\s+/)[0] : "";
    return cls ? name + "." + cls : name;
  }

  function ancestorPath(el) {
    var parts = [];
    for (var node = el; node && node.nodeType === 1 && parts.length < 10; node = node.parentElement) {
      parts.unshift(describe(node));
    }
    return clamp(parts.join(" > "), MAX.path);
  }

  function safeHtml(el) {
    var copy = el.cloneNode(true);
    var drop = copy.querySelectorAll("script, noscript, template");
    for (var i = 0; i < drop.length; i++) drop[i].remove();
    var all = [copy].concat(Array.prototype.slice.call(copy.querySelectorAll("*")));
    for (var j = 0; j < all.length; j++) {
      var node = all[j];
      var names = [];
      for (var k = 0; k < node.attributes.length; k++) names.push(node.attributes[k].name);
      for (var n = 0; n < names.length; n++) {
        var attr = names[n];
        var lower = attr.toLowerCase();
        if (
          lower.indexOf("on") === 0 ||
          SECRET_ATTRIBUTE.test(attr) ||
          (lower === "value" && /^(input|textarea)$/i.test(node.tagName))
        ) {
          node.removeAttribute(attr);
        } else if (lower === "href" || lower === "src" || lower === "action") {
          node.setAttribute(attr, withoutQuery(node.getAttribute(attr)));
        }
      }
    }
    return clamp(copy.outerHTML, MAX.html);
  }

  function attributes(el) {
    var out = [];
    for (var i = 0; i < ATTRIBUTES.length; i++) {
      var name = ATTRIBUTES[i];
      if (!el.hasAttribute(name)) continue;
      var value = el.getAttribute(name);
      if (name === "href" || name === "src") value = withoutQuery(value);
      out.push({ name: name, value: clamp(value, MAX.attr) });
    }
    return out;
  }

  function styles(el) {
    var style = computed(el);
    var out = [];
    for (var i = 0; i < STYLES.length; i++) {
      var value = style.getPropertyValue(STYLES[i]);
      if (value) out.push({ name: STYLES[i], value: clamp(value, 200) });
    }
    return out;
  }

  function componentName(type) {
    if (!type || typeof type === "string") return null;
    if (typeof type === "function") return type.displayName || type.name || null;
    if (typeof type === "object") {
      return (
        type.displayName ||
        (type.render && (type.render.displayName || type.render.name)) ||
        (type.type && componentName(type.type)) ||
        null
      );
    }
    return null;
  }

  // React keeps its fiber on a `__reactFiber$…` key of each DOM node (React 17+).
  function react(el) {
    var key = null;
    for (var name in el) {
      if (name.indexOf("__reactFiber$") === 0 || name.indexOf("__reactInternalInstance$") === 0) {
        key = name;
        break;
      }
    }
    if (!key) return null;
    var components = [];
    var source = null;
    var fiber = el[key];
    for (var steps = 0; fiber && steps < 40 && components.length < MAX.components; steps++) {
      var label = componentName(fiber.type);
      if (label && components.indexOf(label) === -1) components.push(clamp(label, 100));
      if (!source && fiber._debugSource && fiber._debugSource.fileName) {
        var s = fiber._debugSource;
        source = clamp(
          s.fileName + ":" + (s.lineNumber || 0) + ":" + (s.columnNumber || 0),
          500,
        );
      }
      fiber = fiber.return;
    }
    if (components.length === 0 && !source) return null;
    return { components: components, source: source };
  }

  function capture(el) {
    var rect = el.getBoundingClientRect();
    var classes = typeof el.className === "string" ? el.className.trim().split(/\s+/).filter(Boolean) : [];
    return {
      url: withoutQuery(location.href),
      title: clamp(doc.title, 300),
      viewport: { width: whole(window.innerWidth), height: whole(window.innerHeight) },
      element: {
        tag: el.tagName.toLowerCase(),
        selector: selectorFor(el),
        path: ancestorPath(el),
        text: clamp((el.innerText || el.textContent || "").replace(/\s+/g, " ").trim(), MAX.text),
        html: safeHtml(el),
        classes: classes.slice(0, MAX.classes).map(function (c) { return clamp(c, 100); }),
        attributes: attributes(el),
        rect: {
          x: whole(rect.left),
          y: whole(rect.top),
          width: whole(rect.width),
          height: whole(rect.height),
        },
        styles: styles(el),
        react: react(el),
      },
    };
  }

  Object.defineProperty(window, "__watchmanDesign", {
    value: Object.freeze({
      leaving: function () {
        return leaving;
      },
      // A string or null, never an object: Rust reads this through the
      // webview's own serializer, which a NaN or a getter could break.
      take: function () {
        var json = pending;
        pending = null;
        return json;
      },
      // The existing trusted pull path drains a real shortcut; page scripts
      // can read this state but have no setter or IPC to request a capture.
      takeScreenshotRequest: function () {
        var requested = screenshotRequested;
        screenshotRequested = false;
        return requested;
      },
      screenshotPointer: function () {
        if (!screenshotPointer || window.innerWidth <= 0 || window.innerHeight <= 0) return null;
        return {
          x: screenshotPointer.x / window.innerWidth,
          y: screenshotPointer.y / window.innerHeight
        };
      },
      // Only show or hide the picker and its overlay: a pick still needs a
      // trusted click, so page code calling these gains nothing.
      pick: function () {
        if (picker) picker.pick();
      },
      showPicker: function () {
        if (picker) picker.show();
      },
      minimisePicker: function () {
        if (picker) picker.minimise();
      },
      // "open" or "minimised", then " picking" while picking; null before the
      // page is mounted. A string, as take() returns.
      picker: function () {
        return picker ? picker.state() : null;
      },
      // The agent's browser commands (agent.rs). Each returns a string, as
      // take() does. Page code calling them can only read or click itself.
      read: function () {
        return stringify(readPage());
      },
      // browser.pick: what the element picker gives for a pick, for an element
      // the agent names. Nothing is sent or highlighted; the owner's pick stays.
      // `by` is {text} or {role, name}; several matches answer {ambiguous}.
      inspect: function (ref, selector, by) {
        var found = locate(ref, selector, by);
        if (found.ambiguous) return stringify({ ambiguous: found.ambiguous });
        return found.el && found.el.isConnected ? stringify(capture(found.el)) : null;
      },
      click: function (ref, selector, by) {
        return act(ref, selector, null, by);
      },
      type: function (ref, selector, text, by) {
        return act(ref, selector, text, by);
      },
      // Where a picture of one element (or a rectangle of the page) is cut, once
      // it is scrolled into view (snapshot.rs `Region`).
      region: function (ref, selector, by, rect, keep) {
        return stringify(regionOf(ref, selector, by, rect, keep === true));
      },
      // Console errors and warnings since this document loaded.
      consoleLog: function () {
        return stringify({ entries: logged.slice(), dropped: dropped });
      },
      // The agent's pointer (agent.rs `run_pointer`): one step, `{type: "where"|"down"|"move"|"up",
      // ref|selector|by|x,y}`. A string, as take() returns: where it happened, or why not.
      pointer: function (step) {
        return stringify(pointerStep(step));
      },
      // Hides Watchman's own bar and picker pill for a picture (`false`), or shows them again.
      // Not a pick: page code calling it can only hide or show what Watchman put there.
      chrome: function (shown) {
        if (!chromeHost) return "none";
        if (shown === false) chromeHost.style.setProperty("display", "none", "important");
        else chromeHost.style.removeProperty("display");
        return "ok";
      },
      // How many times the page has changed after it went quiet (a hot update,
      // a reload resets it): a string, as take() returns.
      changes: function () {
        return String(changes);
      },
      // "yes" once the selector's element is shown or the text is on the page.
      present: function (selector, text) {
        return present(selector, text) ? "yes" : "no";
      },
      // A reload that the picture after it waits for, as a click's navigation is.
      reload: function () {
        leaving = false;
        listen("beforeunload", markLeaving, { capture: true, once: true });
        window.location.reload();
        return "ok";
      },
    }),
    writable: false,
    configurable: false,
    enumerable: false,
  });

  watchConsole();
  watchChanges();

  // Watchman's own browser bar (BrowserTabView.tsx), drawn without its
  // stylesheet, in Watchman's theme (the owner, 2026-11-17: it was dark in
  // the light theme too). The theme arrives as the page's
  // `prefers-color-scheme`: Watchman pins its window to the chosen theme
  // (appearance.ts syncWindowTheme), so a change shows here at once. Dark:
  // the panel grey the desktop shows over its glass, ink rgb(235,235,235)
  // (appearance.ts defaults); light: the light glass's near white, ink at
  // the light theme's content lightness (18%). Both: a hairline border, 24px
  // icon buttons (`size-6 rounded-md`, faint ink until hovered, the
  // selection fill when on) and a bordered address field that takes the
  // clay accent on focus. The Watchman Whiteboard's menus copy these values
  // (whiteboard page/index.html, `--wb-*`): change them together.
  // Minimised (`.min`), the bar keeps only its last button, so it shrinks in
  // place to a pill around the button that brings it back.
  var BAR_CSS =
    ":host{all:initial;--panel:rgba(33,33,33,.96);--edge:rgba(235,235,235,.1);--ink:rgba(235,235,235,.95);" +
    "--faint:rgba(235,235,235,.55);--hover:rgba(235,235,235,.1);--on:rgba(235,235,235,.14);" +
    "--field:rgba(235,235,235,.05);--shadow:0 6px 24px rgba(0,0,0,.35)}" +
    "@media (prefers-color-scheme:light){:host{--panel:rgba(249,249,249,.96);--edge:rgba(0,0,0,.1);" +
    "--ink:rgba(46,46,46,.95);--faint:rgba(46,46,46,.55);--hover:rgba(46,46,46,.08);--on:rgba(46,46,46,.12);" +
    "--field:rgba(46,46,46,.04);--shadow:0 6px 24px rgba(0,0,0,.12)}}" +
    ".bar{position:fixed;right:12px;bottom:12px;z-index:2147483647;display:flex;align-items:center;gap:4px;" +
    "box-sizing:border-box;height:36px;max-width:calc(100vw - 24px);padding:0 6px;border-radius:10px;" +
    "border:1px solid var(--edge);background:var(--panel);" +
    "box-shadow:var(--shadow);color:var(--ink);" +
    "font:12px/1.2 system-ui,-apple-system,Segoe UI,sans-serif;-webkit-font-smoothing:antialiased}" +
    ".bar.min{height:32px;padding:0 3px;border-radius:16px}" +
    ".bar.min>:not(.toggle){display:none}" +
    "button{all:unset;box-sizing:border-box;flex:none;display:grid;place-items:center;width:24px;height:24px;" +
    "border-radius:6px;cursor:pointer;color:var(--faint)}" +
    "button:hover{background:var(--hover);color:var(--ink)}" +
    "button:focus-visible{outline:2px solid rgba(217,119,87,.7);outline-offset:1px}" +
    "button.on{background:var(--on);color:var(--ink)}" +
    ".bar.min button{border-radius:13px}" +
    "svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}" +
    "input{all:unset;box-sizing:border-box;width:280px;min-width:80px;flex:1 1 auto;height:24px;padding:0 8px;" +
    "border-radius:6px;border:1px solid var(--edge);background:var(--field);" +
    "color:var(--ink)}" +
    "input:focus{border-color:rgba(217,119,87,.6)}" +
    ".status{padding:0 6px;color:var(--faint);white-space:nowrap}" +
    ".hidden{display:none}" +
    ".overlay{position:fixed;inset:0;z-index:2147483646;cursor:crosshair}" +
    // The element under the pointer and its name: Watchman's clay, not blue (the owner, 2026-11-17).
    ".box{position:fixed;pointer-events:none;z-index:2147483646;border:2px solid #d97757;" +
    "background:rgba(217,119,87,.12);border-radius:2px}" +
    ".label{position:fixed;pointer-events:none;z-index:2147483647;padding:2px 6px;border-radius:4px;" +
    "background:#d97757;color:#fff;font:11px/1.4 ui-monospace,monospace;white-space:nowrap}";

  // The icons Watchman's bar draws (lucide), as SVG paths built node by node.
  var ICONS = {
    back: ["m12 19-7-7 7-7", "M19 12H5"],
    forward: ["m9 18 6-6-6-6"],
    reload: [
      "M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8", "M21 3v5h-5",
      "M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16", "M8 16H3v5",
    ],
    pick: [
      "M12.034 12.681a.498.498 0 0 1 .647-.647l9 3.5a.5.5 0 0 1-.033.943l-3.444 1.068a1 1 0 0 0-.66.66l-1.067 3.443a.5.5 0 0 1-.943.033z",
      "M5 3a2 2 0 0 0-2 2", "M19 3a2 2 0 0 1 2 2", "M5 21a2 2 0 0 1-2-2", "M9 3h1", "M9 21h2",
      "M14 3h1", "M3 9v1", "M21 9v2", "M3 14v1",
    ],
    minimise: ["M5 12h14"],
    restore: ["M15 3h6v6", "M9 21H3v-6", "M21 3l-7 7", "M3 21l7-7"],
  };
  var SVG_NS = "http://www.w3.org/2000/svg";

  function setIcon(b, name) {
    var svg = doc.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    var paths = ICONS[name];
    for (var i = 0; i < paths.length; i++) {
      var path = doc.createElementNS(SVG_NS, "path");
      path.setAttribute("d", paths[i]);
      svg.appendChild(path);
    }
    b.replaceChildren(svg);
  }

  function setLabel(b, text) {
    b.title = text;
    b.setAttribute("aria-label", text);
  }

  function barButton(icon, title, onClick) {
    var b = doc.createElement("button");
    b.type = "button";
    setIcon(b, icon);
    setLabel(b, title);
    b.addEventListener("click", function (event) {
      if (!event.isTrusted) return;
      onClick(event);
    });
    return b;
  }

  function buildBarUi(root, onPickClick, onToggleClick) {
    var bar = doc.createElement("div");
    bar.className = "bar";
    var address = doc.createElement("input");
    address.value = location.href;
    address.spellcheck = false;
    address.setAttribute("aria-label", "Address");
    address.addEventListener("keydown", function (event) {
      if (!event.isTrusted || event.key !== "Enter") return;
      var target = normalize(address.value);
      if (target) location.href = target;
    });
    var status = doc.createElement("span");
    status.className = "status hidden";
    var pick = barButton(
      "pick",
      "Pick element: click one to send it to Watchman's chat (Esc cancels)",
      onPickClick,
    );
    // One button minimises and restores. In the window it stays where it is,
    // the bar shrinking around it; in a tab the picker leaves the page and its
    // icon in the tab's bar is the way back.
    var minimiseLabel = SHOW_BAR
      ? "Minimise the bar"
      : "Minimise the picker (its icon in the browser bar brings it back)";
    var toggle = barButton("minimise", minimiseLabel, onToggleClick);
    toggle.classList.add("toggle");
    // A tab has Watchman's own address bar, so its picker is only the picker.
    if (SHOW_BAR) {
      bar.append(
        barButton("back", "Back", function () { history.back(); }),
        barButton("forward", "Forward", function () { history.forward(); }),
        barButton("reload", "Reload", function () { location.reload(); }),
        address,
      );
    }
    bar.append(pick, status, toggle);

    var overlay = doc.createElement("div");
    overlay.className = "overlay hidden";
    var boxEl = doc.createElement("div");
    boxEl.className = "box hidden";
    var labelEl = doc.createElement("div");
    labelEl.className = "label hidden";
    root.append(overlay, boxEl, labelEl, bar);

    return {
      bar: bar,
      address: address,
      status: status,
      pick: pick,
      toggle: toggle,
      overlay: overlay,
      box: boxEl,
      label: labelEl,
      minimiseLabel: minimiseLabel,
    };
  }

  function elementUnderOverlay(host, overlay, x, y) {
    overlay.style.pointerEvents = "none";
    var el = elementFromPoint(x, y);
    overlay.style.pointerEvents = "";
    return el && el !== host && el.nodeType === 1 ? el : null;
  }

  function outlineElement(ui, el) {
    if (!el) {
      ui.box.classList.add("hidden");
      ui.label.classList.add("hidden");
      return;
    }
    var r = el.getBoundingClientRect();
    ui.box.style.left = r.left + "px";
    ui.box.style.top = r.top + "px";
    ui.box.style.width = r.width + "px";
    ui.box.style.height = r.height + "px";
    ui.box.classList.remove("hidden");
    ui.label.textContent = describe(el) + "  " + Math.round(r.width) + "×" + Math.round(r.height);
    ui.label.style.left = Math.max(0, r.left) + "px";
    ui.label.style.top = (r.top > 22 ? r.top - 22 : r.bottom + 4) + "px";
    ui.label.classList.remove("hidden");
  }

  function createPickerController(host, ui) {
    var picking = false;
    var minimised = false;
    var hovered = null;
    var statusTimer = 0;

    function say(text) {
      clearTimeout(statusTimer);
      ui.status.textContent = text;
      ui.status.classList.remove("hidden");
      statusTimer = setTimeout(function () { ui.status.classList.add("hidden"); }, 2500);
    }

    function outline(el) {
      hovered = el;
      outlineElement(ui, el);
    }

    function onMove(event) {
      outline(elementUnderOverlay(host, ui.overlay, event.clientX, event.clientY));
    }

    function onClick(event) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.isTrusted) return;
      var el = elementUnderOverlay(host, ui.overlay, event.clientX, event.clientY) || hovered;
      stop();
      if (!el) return;
      var json = stringify(capture(el));
      if (typeof json !== "string") return;
      pending = json;
      say("Sent to Watchman");
    }

    function onKey(event) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      stop();
    }

    function start() {
      picking = true;
      ui.pick.classList.add("on");
      ui.overlay.classList.remove("hidden");
      ui.overlay.addEventListener("mousemove", onMove);
      ui.overlay.addEventListener("click", onClick, true);
      window.addEventListener("keydown", onKey, true);
      say("Click an element · Esc cancels");
    }

    function stop() {
      picking = false;
      ui.pick.classList.remove("on");
      ui.overlay.classList.add("hidden");
      ui.overlay.removeEventListener("mousemove", onMove);
      ui.overlay.removeEventListener("click", onClick, true);
      window.removeEventListener("keydown", onKey, true);
      outline(null);
    }

    function minimise() {
      stop();
      minimised = true;
      if (SHOW_BAR) {
        ui.bar.classList.add("min");
        setIcon(ui.toggle, "restore");
        setLabel(ui.toggle, "Show the bar and the element picker");
      } else {
        ui.bar.classList.add("hidden");
      }
    }

    function show() {
      minimised = false;
      ui.bar.classList.remove("min", "hidden");
      setIcon(ui.toggle, "minimise");
      setLabel(ui.toggle, ui.minimiseLabel);
    }

    return {
      togglePick: function () { picking ? stop() : start(); },
      toggleMinimise: function () { minimised ? show() : minimise(); },
      pick: function () {
        if (picking) return stop();
        show();
        start();
      },
      show: show,
      minimise: minimise,
      state: function () {
        return (minimised ? "minimised" : "open") + (picking ? " picking" : "");
      },
    };
  }

  function mount() {
    if (!doc.documentElement) return;
    var host = doc.createElement("watchman-browser-bar");
    chromeHost = host;
    var root = host.attachShadow({ mode: "closed" });
    var sheet = new CSSStyleSheet();
    sheet.replaceSync(BAR_CSS);
    root.adoptedStyleSheets = [sheet];

    var ctrl;
    var ui = buildBarUi(
      root,
      function () { ctrl.togglePick(); },
      function () { ctrl.toggleMinimise(); },
    );
    ctrl = createPickerController(host, ui);
    picker = {
      pick: ctrl.pick,
      show: ctrl.show,
      minimise: ctrl.minimise,
      state: ctrl.state,
    };
    // The tests reach the closed shadow root through this; a page never can.
    if (test) test.root = root;
    doc.documentElement.appendChild(host);
    window.addEventListener("popstate", function () { ui.address.value = location.href; });
    window.addEventListener("hashchange", function () { ui.address.value = location.href; });
  }

  // The same rules as `normalize_url` in browser.rs: localhost, a dotless
  // name:port or an IPv4:port go to http; other scheme-less text to https.
  function normalize(input) {
    var text = String(input || "").trim();
    if (!text) return null;
    if (/^https?:\/\//i.test(text)) return text;
    var local =
      /^(localhost|127\.|0\.0\.0\.0|\[::1\])/i.test(text) ||
      /^[^\/.:]+:\d+(\/|$)/.test(text) ||
      /^\d{1,3}(\.\d{1,3}){3}:\d+(\/|$)/.test(text);
    if (local) return "http://" + text;
    var withPort = /^[^\/:]+:\d+(\/|$)/.test(text);
    if (!withPort && /^[a-z][a-z0-9+.-]*:/i.test(text)) return null;
    return "https://" + text;
  }

  // The tests read the capture and the address rules directly: a pick needs a
  // trusted click, which a test can't make.
  if (test) {
    test.capture = capture;
    test.normalize = normalize;
  }

  if (doc.readyState === "loading") {
    doc.addEventListener("DOMContentLoaded", mount, { once: true });
  } else {
    mount();
  }
  // Only a test passes this in (as a Function parameter). In the browser the
  // script runs before any page script, so no page can define it first.
})(typeof __WATCHMAN_DESIGN_TEST__ === "object" ? __WATCHMAN_DESIGN_TEST__ : null);
