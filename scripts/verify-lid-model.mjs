import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { downloadLidLite } from "../dist/lid-lite.js";

// Only scheduled/manual CI invokes this network test, never normal PR gates.
const state = await mkdtemp(join(tmpdir(), "tts-lid-model-ci-"));
try {
  await downloadLidLite(state);
  const directory = join(state, "models", "openclaw-tts-language-router", "lid-lite-608");
  const files = (await readdir(directory)).filter((file) => file.endsWith(".ftz"));
  assert.equal(files.length, 1, "The verified model must be present.");
  const report = join(state, "results.json");
  const result = spawnSync(process.execPath, ["node_modules/vitest/vitest.mjs", "run", "tests/lid-lite.test.ts", "--reporter=default", "--reporter=json", `--outputFile.json=${report}`], {
    env: { ...process.env, LID_LITE_TEST_MODEL: join(directory, files[0]) },
    stdio: "inherit",
    timeout: 120_000
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, "Real-model tests must pass.");
  const counts = JSON.parse(await readFile(report, "utf8"));
  assert.ok(counts.numPassedTests > 0, "The model test suite must actually run.");
  const realModel = counts.testResults.flatMap((suite) => suite.assertionResults)
    .find((test) => test.title === "repairs the cache and preserves the punctuation expected by the pinned model");
  assert.equal(realModel?.status, "passed", "The real inference/cache test must run and pass.");
  assert.equal(counts.numPendingTests, 0, "The model test must not be silently skipped.");
  assert.equal(counts.numTodoTests, 0, "The model test must not contain TODO results.");
  console.log(`Verified pinned lid-lite model: ${counts.numPassedTests} tests, no skips.`);
} finally {
  await rm(state, { recursive: true, force: true });
}
