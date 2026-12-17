"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createBoardProjects, slugifyBoardName } = require("../../skills/debug-board-server/scripts/lib/board-projects");

describe("board-projects", () => {
  it("slugifies names and persists multiple named boards independently", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wb-projects-"));
    try {
      assert.equal(slugifyBoardName("System Design v2!"), "system-design-v2");
      const projects = createBoardProjects(tmp);
      assert.equal(projects.list().active, "main");

      const created = projects.create("API Architecture", [{ id: "e1", type: "text", text: "main note" }]);
      assert.equal(created.active, "api-architecture");
      assert.deepEqual(created.elements, []);

      const backToMain = projects.switchTo("main", [{ id: "e2", type: "rectangle" }]);
      assert.equal(backToMain.active, "main");
      assert.equal(backToMain.elements.length, 1);
      assert.equal(backToMain.elements[0].id, "e1");

      const backToApi = projects.switchTo("api-architecture", backToMain.elements);
      assert.equal(backToApi.elements.length, 1);
      assert.equal(backToApi.elements[0].id, "e2");

      const afterDelete = projects.remove("api-architecture", backToApi.elements);
      assert.equal(afterDelete.active, "main");
      assert.equal(afterDelete.boards.length, 1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
