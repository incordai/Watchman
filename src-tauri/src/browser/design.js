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

  function nameOf(el) {
    var text =
      el.getAttribute("aria-label") ||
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
      var item = { ref: refs.length, tag: el.tagName.toLowerCase(), name: nameOf(el) };
      var role = el.getAttribute("role");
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

  // The element a browser.click or browser.type means: a number from the last
  // read, or a CSS selector.
  function findTarget(ref, selector) {
    if (typeof ref === "number") return refs[ref - 1] || null;
    if (typeof selector === "string" && selector) {
      try {
        return query(selector);
      } catch (e) {
        return null;
      }
    }
    return null;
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

  function act(ref, selector, text) {
    var el = findTarget(ref, selector);
    if (!el || !el.isConnected) return "No such element; read the page again.";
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
      inspect: function (ref, selector) {
        var el = findTarget(ref, selector);
        return el && el.isConnected ? stringify(capture(el)) : null;
      },
      click: function (ref, selector) {
        return act(ref, selector, null);
      },
      type: function (ref, selector, text) {
        return act(ref, selector, text);
      },
    }),
    writable: false,
    configurable: false,
    enumerable: false,
  });

  function mount() {
    if (!doc.documentElement) return;
    var host = doc.createElement("watchman-browser-bar");
    var root = host.attachShadow({ mode: "closed" });
    var sheet = new CSSStyleSheet();
    // Watchman's own browser bar (BrowserTabView.tsx), drawn without its
    // stylesheet. The default dark theme's colours: the panel grey the desktop
    // shows over its glass, ink rgb(235,235,235) (appearance.ts defaults), a
    // hairline border, 24px icon buttons
    // (`size-6 rounded-md`, faint ink until hovered, the selection fill when
    // on) and a bordered address field that takes the clay accent on focus.
    // Minimised (`.min`), the bar keeps only its last button, so it shrinks in
    // place to a pill around the button that brings it back.
    sheet.replaceSync(
      ":host{all:initial}" +
        ".bar{position:fixed;right:12px;bottom:12px;z-index:2147483647;display:flex;align-items:center;gap:4px;" +
        "box-sizing:border-box;height:36px;max-width:calc(100vw - 24px);padding:0 6px;border-radius:10px;" +
        "border:1px solid rgba(235,235,235,.1);background:rgba(33,33,33,.96);" +
        "box-shadow:0 6px 24px rgba(0,0,0,.35);color:rgba(235,235,235,.95);" +
        "font:12px/1.2 system-ui,-apple-system,Segoe UI,sans-serif;-webkit-font-smoothing:antialiased}" +
        ".bar.min{height:32px;padding:0 3px;border-radius:16px}" +
        ".bar.min>:not(.toggle){display:none}" +
        "button{all:unset;box-sizing:border-box;flex:none;display:grid;place-items:center;width:24px;height:24px;" +
        "border-radius:6px;cursor:pointer;color:rgba(235,235,235,.55)}" +
        "button:hover{background:rgba(235,235,235,.1);color:rgba(235,235,235,.95)}" +
        "button:focus-visible{outline:2px solid rgba(217,119,87,.7);outline-offset:1px}" +
        "button.on{background:rgba(235,235,235,.14);color:rgba(235,235,235,.95)}" +
        ".bar.min button{border-radius:13px}" +
        "svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}" +
        "input{all:unset;box-sizing:border-box;width:280px;min-width:80px;flex:1 1 auto;height:24px;padding:0 8px;" +
        "border-radius:6px;border:1px solid rgba(235,235,235,.1);background:rgba(235,235,235,.05);" +
        "color:rgba(235,235,235,.95)}" +
        "input:focus{border-color:rgba(217,119,87,.6)}" +
        ".status{padding:0 6px;color:rgba(235,235,235,.55);white-space:nowrap}" +
        ".hidden{display:none}" +
        ".overlay{position:fixed;inset:0;z-index:2147483646;cursor:crosshair}" +
        ".box{position:fixed;pointer-events:none;z-index:2147483646;border:2px solid #3b82f6;" +
        "background:rgba(59,130,246,.12);border-radius:2px}" +
        ".label{position:fixed;pointer-events:none;z-index:2147483647;padding:2px 6px;border-radius:4px;" +
        "background:#3b82f6;color:#fff;font:11px/1.4 ui-monospace,monospace;white-space:nowrap}",
    );
    root.adoptedStyleSheets = [sheet];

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
    var SVG = "http://www.w3.org/2000/svg";

    function setIcon(b, name) {
      var svg = doc.createElementNS(SVG, "svg");
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("aria-hidden", "true");
      var paths = ICONS[name];
      for (var i = 0; i < paths.length; i++) {
        var path = doc.createElementNS(SVG, "path");
        path.setAttribute("d", paths[i]);
        svg.appendChild(path);
      }
      b.replaceChildren(svg);
    }

    function setLabel(b, text) {
      b.title = text;
      b.setAttribute("aria-label", text);
    }

    function button(icon, title, onClick) {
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
    var pick = button("pick", "Pick element: click one to send it to Watchman's chat (Esc cancels)", function () {
      picking ? stop() : start();
    });
    // One button minimises and restores. In the window it stays where it is,
    // the bar shrinking around it; in a tab the picker leaves the page and its
    // icon in the tab's bar is the way back.
    var MINIMISE_LABEL = SHOW_BAR
      ? "Minimise the bar"
      : "Minimise the picker (its icon in the browser bar brings it back)";
    var toggle = button("minimise", MINIMISE_LABEL, function () {
      minimised ? show() : minimise();
    });
    toggle.classList.add("toggle");
    // A tab has Watchman's own address bar, so its picker is only the picker.
    if (SHOW_BAR) {
      bar.append(
        button("back", "Back", function () { history.back(); }),
        button("forward", "Forward", function () { history.forward(); }),
        button("reload", "Reload", function () { location.reload(); }),
        address,
      );
    }
    bar.append(pick, status, toggle);

    var overlay = doc.createElement("div");
    overlay.className = "overlay hidden";
    var box = doc.createElement("div");
    box.className = "box hidden";
    var label = doc.createElement("div");
    label.className = "label hidden";
    root.append(overlay, box, label, bar);

    var picking = false;
    var minimised = false;

    function minimise() {
      stop();
      minimised = true;
      if (SHOW_BAR) {
        bar.classList.add("min");
        setIcon(toggle, "restore");
        setLabel(toggle, "Show the bar and the element picker");
      } else {
        bar.classList.add("hidden");
      }
    }

    function show() {
      minimised = false;
      bar.classList.remove("min", "hidden");
      setIcon(toggle, "minimise");
      setLabel(toggle, MINIMISE_LABEL);
    }
    var hovered = null;
    var statusTimer = 0;

    function say(text) {
      clearTimeout(statusTimer);
      status.textContent = text;
      status.classList.remove("hidden");
      statusTimer = setTimeout(function () { status.classList.add("hidden"); }, 2500);
    }

    function target(x, y) {
      overlay.style.pointerEvents = "none";
      var el = elementFromPoint(x, y);
      overlay.style.pointerEvents = "";
      return el && el !== host && el.nodeType === 1 ? el : null;
    }

    function outline(el) {
      hovered = el;
      if (!el) {
        box.classList.add("hidden");
        label.classList.add("hidden");
        return;
      }
      var r = el.getBoundingClientRect();
      box.style.left = r.left + "px";
      box.style.top = r.top + "px";
      box.style.width = r.width + "px";
      box.style.height = r.height + "px";
      box.classList.remove("hidden");
      label.textContent = describe(el) + "  " + Math.round(r.width) + "×" + Math.round(r.height);
      label.style.left = Math.max(0, r.left) + "px";
      label.style.top = (r.top > 22 ? r.top - 22 : r.bottom + 4) + "px";
      label.classList.remove("hidden");
    }

    function onMove(event) {
      outline(target(event.clientX, event.clientY));
    }

    function onClick(event) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.isTrusted) return;
      var el = target(event.clientX, event.clientY) || hovered;
      stop();
      if (!el) return;
      var json = stringify(capture(el));
      if (typeof json !== "string") return;
      pending = json;
      say("Sent to Watchman");
    }

    function onKey(event) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        stop();
      }
    }

    function start() {
      picking = true;
      pick.classList.add("on");
      overlay.classList.remove("hidden");
      overlay.addEventListener("mousemove", onMove);
      overlay.addEventListener("click", onClick, true);
      window.addEventListener("keydown", onKey, true);
      say("Click an element · Esc cancels");
    }

    function stop() {
      picking = false;
      pick.classList.remove("on");
      overlay.classList.add("hidden");
      overlay.removeEventListener("mousemove", onMove);
      overlay.removeEventListener("click", onClick, true);
      window.removeEventListener("keydown", onKey, true);
      outline(null);
    }

    picker = {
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
    // The tests reach the closed shadow root through this; a page never can.
    if (test) test.root = root;
    doc.documentElement.appendChild(host);
    window.addEventListener("popstate", function () { address.value = location.href; });
    window.addEventListener("hashchange", function () { address.value = location.href; });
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
