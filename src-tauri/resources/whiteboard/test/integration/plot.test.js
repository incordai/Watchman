"use strict";

require("../support/private-temp");

// Watchman Whiteboard: draw_plot and draw_chart through the MCP server, the real board server and a fake page (no
// browser, no AI). Both reach the page as an ordinary draw Job of the board's own elements, with ids PREFIX-...

const test = require("node:test");
const assert = require("node:assert/strict");
const { boardWithPage, textOf, el } = require("../support/mcp-harness");

const PORT = 46200 + Math.floor(Math.random() * 600) * 2;

// The fake page draws each Skeleton as an element of the same id.
// @purity pure
const drawn = (job) => job.elements.map((s) => el(s.id, { type: s.type, x: job.x + s.x, y: job.y + s.y, ...(s.text ? { text: s.text } : {}) }));

test("draw_plot and draw_chart draw the board's own elements, with ids an agent can edit, and say the summary", async () => {
  const { mcp, page, close } = await boardWithPage("plot", PORT);
  try {
    const tools = (await mcp.rpc("tools/list", {})).result.tools;
    for (const name of ["draw_plot", "draw_chart"]) {
      const tool = tools.find((t) => t.name === name);
      assert.ok(tool, `${name} is listed`);
      assert.doesNotMatch(tool.description, /Claude|Codex|Gemini/);
    }

    const plotting = mcp.tool("draw_plot", { functions: [{ expr: "sin(x)" }, { expr: "x^2/4", color: "red", label: "parabola" }], x: [-6, 6], title: "Two curves" });
    const plotJob = await page.answer("draw", drawn);
    const ids = plotJob.elements.map((s) => s.id);
    for (const id of ["p1-axis-x", "p1-axis-y", "p1-title", "p1-f1-1", "p1-f1-label", "p1-f2-1", "p1-f2-label"]) assert.ok(ids.includes(id), id);
    assert.equal(plotJob.elements.find((s) => s.id === "p1-f2-label").text, "parabola");
    assert.match(textOf(await plotting), /^ok op=\d+ kind=plot n=\d+ box=[-\d,]+ prefix=p1 x=-6\.\.6 y=-?[\d.]+\.\.[\d.]+$/);

    const badPlot = await mcp.tool("draw_plot", { functions: [{ expr: "sin(x" }] });
    assert.match(textOf(badPlot), /^InvalidPlot message="functions\[0\]: [^"]+"\nnext: fix the field/);
    assert.equal(page.jobs("draw").length, 1, "a bad plot sends no Job");

    const charting = mcp.tool("draw_chart", {
      kind: "bar", categories: ["Mon", "Tue", "Wed"], series: [{ name: "Cups", values: [3, 6, 0] }], explain: "Tuesday was the busiest.",
    });
    const chartJob = await page.answer("draw", drawn);
    assert.ok(chartJob.elements.find((s) => s.id === "c1-s1-b2" && s.type === "rectangle"));
    assert.equal(chartJob.elements.find((s) => s.id === "c1-explain").text, "Tuesday was the busiest.");
    assert.match(textOf(await charting), /^ok op=\d+ kind=chart n=\d+ box=[-\d,]+ prefix=c1\nsummary: Cups: n = 3, mean = 3, median = 3, sd = 3, min = 0 \(Wed\), max = 6 \(Tue\)$/);

    // read_board finds the parts by id, so one can be changed.
    assert.match(textOf(await mcp.tool("read_board", { limit: 200 })), /\nc1-explain\ttext\tTuesday was the busiest\.(\n|$)/);
  } finally {
    assert.equal(await close(), 0);
  }
});
