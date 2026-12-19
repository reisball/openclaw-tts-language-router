import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { describe, expect, it } from "vitest";

import { runWithRegistryProbe } from "./helpers/registry-probe-subprocess.mjs";
import {
  CANONICAL_NPM_REGISTRY_ENVELOPES,
  hardNpmEnvelopeMutations,
  MALFORMED_OR_CONFLICTING_REGISTRY_DOCUMENTS
} from "./helpers/npm-registry-envelopes.mjs";

const root = process.cwd();
const smokeScript = join(root, "scripts", "verify-beta3-host-contract.mjs");

const runBeta3Probe = (options) => runWithRegistryProbe({ smokeScript, cwd: root, ...options });
const hardEnvelopeCases = CANONICAL_NPM_REGISTRY_ENVELOPES.flatMap(hardNpmEnvelopeMutations);

describe("exact beta.3 registry probe subprocess", () => {
  it.each([
    ...CANONICAL_NPM_REGISTRY_ENVELOPES,
    { label: "transient timeout", stderr: "npm error code ETIMEDOUT" },
    { label: "registry availability failure", stderr: "npm error code E503" }
  ])("requires completion instead of skipping $label in strict CLI mode", async ({ stdout, stderr }) => {
    const launcherRoot = await mkdtemp(join(tmpdir(), "strict-registry-launcher-"));
    try {
      const launcher = join(launcherRoot, "strict.mjs");
      await writeFile(launcher, [
        'import { spawnSync } from "node:child_process";',
        `const result = spawnSync(process.execPath, [${JSON.stringify(smokeScript)}, "--require-completion"], { stdio: "inherit" });`,
        'if (result.error) throw result.error;',
        'process.exitCode = result.status ?? 1;'
      ].join("\n"));
      const { result, remainingHostTrees } = await runBeta3Probe({ smokeScript: launcher, stdout, stderr });

      expect(result.error).toBeUndefined();
      expect(result.status).not.toBe(0);
      expect(result.stdout).not.toContain("Skipped exact OpenClaw");
      expect(result.stderr).toContain("--require-completion");
      expect(result.stderr).toContain("npm registry is not reachable");
      expect(remainingHostTrees).toEqual([]);
    } finally {
      await rm(launcherRoot, { recursive: true, force: true });
    }
  });

  it.each(CANONICAL_NPM_REGISTRY_ENVELOPES)("accepts the complete $label and cleans up", async ({ stdout, stderr }) => {
    const { result, remainingHostTrees } = await runBeta3Probe({ stdout, stderr });

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Skipped exact OpenClaw 2026.8.1-beta.3 host-contract smoke");
    expect(remainingHostTrees).toEqual([]);
  });

  it.each(hardEnvelopeCases)("rejects $label without laundering its root cause", async ({ stdout, stderr }) => {
    const { result, remainingHostTrees } = await runBeta3Probe({ stdout, stderr });

    expect(result.error).toBeUndefined();
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain("Skipped exact OpenClaw");
    expect(result.stderr).toContain("was not a recognized transient registry failure");
    expect(remainingHostTrees).toEqual([]);
  });

  it.each(MALFORMED_OR_CONFLICTING_REGISTRY_DOCUMENTS)("rejects $label and cleans up", async ({ stdout, stderr }) => {
    const { result, remainingHostTrees } = await runBeta3Probe({ stdout, stderr });

    expect(result.error).toBeUndefined();
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain("Skipped exact OpenClaw");
    expect(result.stderr).toContain("was not a recognized transient registry failure");
    expect(remainingHostTrees).toEqual([]);
  });

  it.each([
    ["transient DNS failure", "npm error code EAI_AGAIN\nnpm error request to https://registry.npmjs.org/openclaw failed, reason: getaddrinfo EAI_AGAIN registry.npmjs.org"],
    ["transient connection failure", "npm error code ECONNREFUSED\nnpm error connect ECONNREFUSED"],
    ["transient endpoint timeout", "npm error code ETIMEDOUT\nnpm error request to https://registry.npmjs.org/openclaw failed, reason: connect ETIMEDOUT 203.0.113.10:443"],
    ["transient IPv6 route failure", "npm error code ENETUNREACH\nnpm error connect ENETUNREACH 2001:db8::1:443 - Local (:::0)"],
    ["transient socket read failure", "npm error code ECONNRESET\nnpm error read ECONNRESET"],
    ["transient numeric registry code", "npm error code E503"],
    ["transient registry availability failure", "npm error code E503\n503 Service Unavailable"],
    ["transient registry HTTP availability failure", "503 Service Unavailable"]
  ])("accepts a %s, reports the skip, and removes the temporary host tree", async (_label, stderr) => {
    const { result, remainingHostTrees } = await runBeta3Probe({ stderr });

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Skipped exact OpenClaw 2026.8.1-beta.3 host-contract smoke");
    expect(remainingHostTrees).toEqual([]);
  });

  it.each([
    ["missing package or version", "npm error code E404\n404 Not Found - No match found for version\ncause ECONNRESET"],
    ["authentication failure", "npm error code E401\nUnable to authenticate\ncause ETIMEDOUT"],
    ["configuration failure", "npm error code ERR_INVALID_URL\nInvalid npm configuration\ncause ENOTFOUND"],
    ["unknown failure", "npm error code EUNKNOWN\nAn unknown registry failure occurred\ncause ECONNRESET"],
    ["unrecognized numeric registry code", "npm error code E505"]
  ])("rejects a %s even when output resembles a transient failure", async (_label, stderr) => {
    const { result, remainingHostTrees } = await runBeta3Probe({ stderr });

    expect(result.error).toBeUndefined();
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain("Skipped exact OpenClaw");
    expect(result.stderr).toContain("was not a recognized transient registry failure");
    expect(remainingHostTrees).toEqual([]);
  });

  it.each([
    ["inline authorization text", "npm error code ETIMEDOUT\nnpm error connect ETIMEDOUT auth=required"],
    ["inline npm configuration text", "npm error code EAI_AGAIN\nnpm error request to https://registry.npmjs.org/openclaw failed, reason: getaddrinfo EAI_AGAIN registry.npmjs.org cafile=/isolated/ca.pem"],
    ["inline certificate text", "npm error code ETIMEDOUT\nnpm error request to https://registry.npmjs.org/openclaw failed, reason: connect ETIMEDOUT registry.npmjs.org:443 certificate=revoked"],
    ["an IPv6 diagnostic suffix", "npm error code ENETUNREACH\nnpm error connect ENETUNREACH 2001:db8::1:443 - Local (:::0) certificate=untrusted"],
    ["an unknown operation suffix", "npm error code ETIMEDOUT\nnpm error connect ETIMEDOUT unexpected-suffix"],
    ["a code-less operation", "npm error connect registry.npmjs.org:443"]
  ])("rejects a transient prefix followed by %s", async (_label, stderr) => {
    const { result, remainingHostTrees } = await runBeta3Probe({ stderr });

    expect(result.error).toBeUndefined();
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain("Skipped exact OpenClaw");
    expect(result.stderr).toContain("was not a recognized transient registry failure");
    expect(remainingHostTrees).toEqual([]);
  });

  it("rejects unparsed mixed text inside a JSON registry diagnostic", async () => {
    const stdout = `${JSON.stringify({
      error: {
        code: "ETIMEDOUT",
        summary: "connect ETIMEDOUT certificate=untrusted",
        detail: ""
      }
    }, null, 2)}\n`;
    const { result, remainingHostTrees } = await runBeta3Probe({ stdout, stderr: "npm error code ETIMEDOUT" });

    expect(result.error).toBeUndefined();
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain("Skipped exact OpenClaw");
    expect(result.stderr).toContain("was not a recognized transient registry failure");
    expect(remainingHostTrees).toEqual([]);
  });

  it.each([
    ["a transient timeout plus an expired token", "npm error code ETIMEDOUT\nnpm error Expired or revoked token."],
    ["an unknown code plus an HTTP 503", "npm error code EUNKNOWN\nnpm error 503 Service Unavailable"],
    ["a transient code plus an additional unknown diagnostic", "npm error code ETIMEDOUT\nnpm error unexpected certificate state"],
    ["a code-less npm diagnostic", "npm error request to registry.npmjs.org failed"],
    ["an HTTP 503 with an unparsed suffix", "npm error 503 Service Unavailable with unexpected certificate state"]
  ])("rejects %s and cleans the complete temporary host tree", async (_label, stderr) => {
    const { result, remainingHostTrees } = await runBeta3Probe({ stderr });

    expect(result.error).toBeUndefined();
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain("Skipped exact OpenClaw");
    expect(result.stderr).toContain("was not a recognized transient registry failure");
    expect(remainingHostTrees).toEqual([]);
  });

  it("cleans the temporary host tree when isolated environment construction fails before the probe", async () => {
    const { result, remainingHostTrees } = await runBeta3Probe({ omitPath: true });

    expect(result.error).toBeUndefined();
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("isolated smoke requires PATH");
    expect(remainingHostTrees).toEqual([]);
  });

  it("rejects a missing npm executable as a process error", async () => {
    const { result, remainingHostTrees } = await runBeta3Probe({ provideNpm: false });

    expect(result.error).toBeUndefined();
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain("Skipped exact OpenClaw");
    expect(result.stderr).toContain("npm registry probe could not be started or completed");
    expect(remainingHostTrees).toEqual([]);
  });

  it("rejects a signaled registry probe even when its output resembles a transient failure", async () => {
    const { result, remainingHostTrees } = await runBeta3Probe({
      stderr: "npm error code ETIMEDOUT",
      signal: "SIGTERM"
    });

    expect(result.error).toBeUndefined();
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain("Skipped exact OpenClaw");
    expect(result.stderr).toContain("npm registry probe did not complete normally");
    expect(remainingHostTrees).toEqual([]);
  });

  it.each([
    ["malformed JSON", "not-json", "npm registry probe did not return JSON"],
    ["a missing version", "null", "npm registry probe returned unexpected OpenClaw version"]
  ])("rejects successful probe output containing %s", async (_label, stdout, expectedError) => {
    const { result, remainingHostTrees } = await runBeta3Probe({ stdout, status: 0 });

    expect(result.error).toBeUndefined();
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain("Skipped exact OpenClaw");
    expect(result.stderr).toContain(expectedError);
    expect(remainingHostTrees).toEqual([]);
  });
});
