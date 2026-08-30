import { join } from "node:path";
import process from "node:process";
import { describe, expect, it } from "vitest";

import { runWithRegistryProbe } from "./helpers/registry-probe-subprocess.mjs";

const root = process.cwd();
const smokeScript = join(root, "scripts", "verify-peer-install.mjs");
const runPeerProbe = (options) => runWithRegistryProbe({ smokeScript, cwd: root, ...options });

describe("exact latest-peer registry probe subprocess", () => {
  it.each([
    ["transient DNS failure", "npm error code EAI_AGAIN\nnpm error request to https://registry.npmjs.org/openclaw failed, reason: getaddrinfo EAI_AGAIN registry.npmjs.org"],
    ["transient connection failure", "npm error code ECONNREFUSED\nnpm error connect ECONNREFUSED"],
    ["transient registry availability failure", "npm error code E503\n503 Service Unavailable"],
    ["transient registry HTTP availability failure", "503 Service Unavailable"]
  ])("accepts a %s, reports the skip, and removes the temporary peer tree", async (_label, stderr) => {
    const { result, remainingHostTrees } = await runPeerProbe({ stderr });

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Skipped packed peer-install verification");
    expect(remainingHostTrees).toEqual([]);
  });

  it.each([
    ["a transient timeout plus an expired token", "npm error code ETIMEDOUT\nnpm error Expired or revoked token."],
    ["an unknown code plus an HTTP 503", "npm error code EUNKNOWN\nnpm error 503 Service Unavailable"],
    ["a transient code plus an additional unknown diagnostic", "npm error code ETIMEDOUT\nnpm error unexpected certificate state"],
    ["a code-less npm diagnostic", "npm error request to registry.npmjs.org failed"],
    ["an HTTP 503 with an unparsed suffix", "npm error 503 Service Unavailable with unexpected certificate state"]
  ])("rejects %s, preserves cleanup, and cannot report a skip", async (_label, stderr) => {
    const { result, remainingHostTrees } = await runPeerProbe({ stderr });

    expect(result.error).toBeUndefined();
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain("Skipped packed peer-install verification");
    expect(result.stderr).toContain("was not a recognized transient registry failure");
    expect(remainingHostTrees).toEqual([]);
  });

  it.each([
    ["missing package or version", "npm error code E404\n404 Not Found - No match found for version\ncause ECONNRESET"],
    ["authentication failure", "npm error code E401\nUnable to authenticate\ncause ETIMEDOUT"],
    ["configuration failure", "npm error code ERR_INVALID_URL\nInvalid npm configuration\ncause ENOTFOUND"],
    ["unknown failure", "npm error code EUNKNOWN\nAn unknown registry failure occurred\ncause ECONNRESET"]
  ])("rejects a %s, preserves cleanup, and does not report a skip", async (_label, stderr) => {
    const { result, remainingHostTrees } = await runPeerProbe({ stderr });

    expect(result.error).toBeUndefined();
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain("Skipped packed peer-install verification");
    expect(result.stderr).toContain("was not a recognized transient registry failure");
    expect(remainingHostTrees).toEqual([]);
  });

  it("rejects a missing npm executable as a process error and cleans up", async () => {
    const { result, remainingHostTrees } = await runPeerProbe({ provideNpm: false });

    expect(result.error).toBeUndefined();
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("peer-install npm registry probe could not be started or completed");
    expect(remainingHostTrees).toEqual([]);
  });

  it("rejects a signaled probe with transient-looking output and cleans up", async () => {
    const { result, remainingHostTrees } = await runPeerProbe({
      stderr: "npm error code ETIMEDOUT",
      signal: "SIGTERM"
    });

    expect(result.error).toBeUndefined();
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("peer-install npm registry probe did not complete normally");
    expect(remainingHostTrees).toEqual([]);
  });

  it.each([
    ["malformed JSON", "not-json", "peer-install npm registry probe did not return JSON"],
    ["a missing version", "null", "peer-install npm registry probe returned unexpected OpenClaw version"]
  ])("rejects successful probe output containing %s and cleans up", async (_label, stdout, expectedError) => {
    const { result, remainingHostTrees } = await runPeerProbe({ stdout, status: 0 });

    expect(result.error).toBeUndefined();
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain("Skipped packed peer-install verification");
    expect(result.stderr).toContain(expectedError);
    expect(remainingHostTrees).toEqual([]);
  });
});
