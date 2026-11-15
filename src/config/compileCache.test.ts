import { describe, expect, it } from "vitest";

/*
 * The test run leaves nothing in the temp folder (the owner's rule), and Node's compile cache would
 * write a node-compile-cache folder there for any process of the run that turns it on (a tool a test
 * starts, a dependency that calls module.enableCompileCache). vitest.config.ts turns it off for the
 * run's own processes and everything they start.
 */
describe("the test run's processes", () => {
  it("run with Node's compile cache turned off", () => {
    expect(process.env.NODE_DISABLE_COMPILE_CACHE).toBe("1");
  });
});
