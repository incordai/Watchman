// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

const TAGS = new Set(["div", "article", "p", "span", "button", "svg", "path", "circle", "line", "polyline", "rect", "g"]);
const ATTRIBUTES = new Set([
  "class", "role", "disabled", "type", "title", "aria-label", "aria-expanded",
  "aria-hidden", "data-notice", "data-notice-stack", "data-notice-list", "data-notice-group", "data-notice-tone",
  "viewBox", "width", "height", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin",
  "fill", "d", "cx", "cy", "r", "x", "y", "x1", "x2", "y1", "y2", "points", "rx",
]);

type NoticeNode = string | {
  tag: string;
  attributes: [string, string][];
  children: NoticeNode[];
  order?: string;
  button?: number;
  focused?: boolean;
};

/**
 * Projects the visible cards as inert data, keeping each action in its React owner.
 * Topic: watchman notices
 */
export function projectNotices(stack: HTMLElement) {
  const buttons: HTMLButtonElement[] = [];
  const copy = (node: Node): NoticeNode => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
    if (!(node instanceof Element) || !TAGS.has(node.localName) || node.hasAttribute("hidden")) return "";
    const result: NoticeNode = {
      tag: node.localName,
      attributes: Array.from(node.attributes).filter(({ name }) => ATTRIBUTES.has(name)).map(({ name, value }) => [name, value]),
      children: Array.from(node.childNodes, copy),
    };
    if (node instanceof HTMLElement && node.style.order) result.order = node.style.order;
    if (node instanceof HTMLButtonElement) {
      result.button = buttons.push(node) - 1;
      if (node === document.activeElement) result.focused = true;
    }
    return result;
  };
  return { markup: JSON.stringify(copy(stack)), buttons };
}

/**
 * Builds the popup's visual copy without interpreting any notice text as HTML.
 * Topic: watchman notices
 */
export function drawNotice(node: NoticeNode, inSvg = false): Node {
  if (typeof node === "string") return document.createTextNode(node);
  if (!TAGS.has(node.tag)) return document.createTextNode("");
  const svg = inSvg || node.tag === "svg";
  const element = svg ? document.createElementNS("http://www.w3.org/2000/svg", node.tag) : document.createElement(node.tag);
  for (const [name, value] of node.attributes) {
    if (ATTRIBUTES.has(name) && !((name === "fill" || name === "stroke") && /url\s*\(/i.test(value))) {
      element.setAttribute(name, value);
    }
  }
  if (element instanceof HTMLElement && node.order) element.style.order = node.order;
  if (element instanceof HTMLButtonElement && Number.isInteger(node.button)) {
    element.dataset.noticeAction = String(node.button);
    if (node.focused) element.dataset.noticeFocus = "";
  }
  element.append(...node.children.map((child) => drawNotice(child, svg)));
  return element;
}
