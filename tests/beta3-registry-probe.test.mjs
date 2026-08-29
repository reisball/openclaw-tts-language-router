import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const smokeScript = join(root, "scripts", "verify-beta3-host-contract.mjs");

async function runWithRegistryProbe({ stdout = "", stderr = "", status = 1, signal, provideNpm = true }) {
  const fixtureRoot = await mkdtemp(join(tmpdir(), "beta3-registry-probe-test-"));
  const executableDirectory = join(fixtureRoot, "bin");
  const hostTemp = join(fixtureRoot, "host-temp");
  await mkdir(executableDirectory);
  await mkdir(hostTemp);

  try {
    if (provideNpm) {
      const fakeNpm = join(executableDirectory, "npm");
      await writeFile(fakeNpm, [
        `#!${process.execPath}`,
        `process.stdout.write(${JSON.stringify(stdout)});`,
        `process.stderr.write(${JSON.stringify(stderr)});`,
        signal ? `process.kill(process.pid, ${JSON.stringify(signal)});` : `process.exitCode = ${status};`,
        ""
      ].join("\n"));
      await chmod(fakeNpm, 0o755);
    }

    const result = spawnSync(process.execPath, [smokeScript], {
      cwd: root,
      env: {
        ...process.env,
        PATH: executableDirectory,
        TMPDIR: hostTemp,
        TMP: hostTemp,
        TEMP: hostTemp
      },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 10_000
    });
    const remainingHostTrees = await readdir(hostTemp);
    return { result, remainingHostTrees };
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true });
  }
}

describe("exact beta.3 registry probe subprocess", () => {
  it.each([
    ["transient DNS failure", "npm error code EAI_AGAIN\nnpm error request to registry failed"],
    ["transient connection failure", "npm error code ECONNREFUSED\nnpm error connect ECONNREFUSED"],
    ["transient registry availability failure", "npm error code E503\n503 Service Unavailable"],
    ["transient registry HTTP availability failure", "503 Service Unavailable"]
  ])("accepts a %s, reports the skip, and removes the temporary host tree", async (_label, stderr) => {
    const { result, remainingHostTrees } = await runWithRegistryProbe({ stderr });

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Skipped exact OpenClaw 2026.8.1-beta.3 host-contract smoke");
    expect(remainingHostTrees).toEqual([]);
  });

  it.each([
    ["missing package or version", "npm error code E404\n404 Not Found - No match found for version\ncause ECONNRESET"],
    ["authentication failure", "npm error code E401\nUnable to authenticate\ncause ETIMEDOUT"],
    ["configuration failure", "npm error code ERR_INVALID_URL\nInvalid npm configuration\ncause ENOTFOUND"],
    ["unknown failure", "npm error code EUNKNOWN\nAn unknown registry failure occurred\ncause ECONNRESET"]
  ])("rejects a %s even when output resembles a transient failure", async (_label, stderr) => {
    const { result, remainingHostTrees } = await runWithRegistryProbe({ stderr });

    expect(result.error).toBeUndefined();
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain("Skipped exact OpenClaw");
    expect(result.stderr).toContain("was not a recognized transient registry failure");
    expect(remainingHostTrees).toEqual([]);
  });

  it("rejects a missing npm executable as a process error", async () => {
    const { result, remainingHostTrees } = await runWithRegistryProbe({ provideNpm: false });

    expect(result.error).toBeUndefined();
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain("Skipped exact OpenClaw");
    expect(result.stderr).toContain("npm registry probe could not be started or completed");
    expect(remainingHostTrees).toEqual([]);
  });

  it("rejects a signaled registry probe even when its output resembles a transient failure", async () => {
    const { result, remainingHostTrees } = await runWithRegistryProbe({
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
    const { result, remainingHostTrees } = await runWithRegistryProbe({ stdout, status: 0 });

    expect(result.error).toBeUndefined();
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain("Skipped exact OpenClaw");
    expect(result.stderr).toContain(expectedError);
    expect(remainingHostTrees).toEqual([]);
  });
});
