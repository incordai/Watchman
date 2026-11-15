import { defineConfig } from "vitest/config";

// A test run leaves nothing in the temp folder (the owner's rule). Node's compile cache writes a
// node-compile-cache folder there for any process that turns it on (module.enableCompileCache, as tsc
// and vite's command line do), so it is off for the run's workers and everything they start, which
// are forked after this is read. Checked by src/config/compileCache.test.ts.
process.env.NODE_DISABLE_COMPILE_CACHE = "1";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    setupFiles: ["src/testLiveEngineGuard.ts"],
  },
});
