import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { evaluateNpmViewVersionProbe } from "./lib/npm-registry-probe.mjs";

/**
 * Proves a fresh, normal consumer installation of the exact packed plugin
 * alongside `openclaw@2026.9.1-beta.1` resolves without ERESOLVE: standard npm
 * peer resolution, with the peer present, and without --legacy-peer-deps,
 * --force, or omitted peers. Requires registry access for the pinned host
 * version and the plugin's other registry-sourced transitive setup; it is run
 * as part of `npm run check` and skipped with a clear message when the
 * registry is unreachable unless --require-completion is supplied.
 */
// Local runs may skip transient registry outages; CI can require a completed smoke.
const requireCompletion = process.argv.slice(2).includes("--require-completion");
const root = process.cwd();
const packageJson = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const hostVersion = "2026.9.1-beta.1";
const workspace = mkdtempSync(join(tmpdir(), "openclaw-tts-language-router-peer-install-"));

function run(command, args, cwd) {
  return execFileSync(command, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function verifyPeerInstall() {
  const registryProbe = spawnSync("npm", ["view", `openclaw@${hostVersion}`, "version", "--json"], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 30_000
  });
  const registry = evaluateNpmViewVersionProbe(registryProbe, {
    expectedVersion: hostVersion,
    label: "peer-install npm registry probe"
  });
  if (registry.skipped) {
    if (requireCompletion) {
      throw new Error("Packed peer-install verification requires completion (--require-completion), but the npm registry is not reachable.");
    }
    console.log("Skipped packed peer-install verification: the npm registry is not reachable.");
    return;
  }

  const packed = JSON.parse(run("npm", ["pack", "--json", "--pack-destination", workspace], root));
  const filename = packed[0]?.filename;
  if (typeof filename !== "string") throw new Error("npm pack did not report a package artifact.");

  const consumer = join(workspace, "consumer");
  mkdirSync(consumer, { recursive: true });
  writeFileSync(
    join(consumer, "package.json"),
    `${JSON.stringify({ name: "peer-install-smoke", version: "0.0.0", private: true, type: "module" }, null, 2)}\n`
  );

  run("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund", `openclaw@${hostVersion}`, join(workspace, filename)], consumer);

  const installedHost = JSON.parse(readFileSync(join(consumer, "node_modules", "openclaw", "package.json"), "utf8"));
  if (installedHost.version !== hostVersion) {
    throw new Error(`Expected the exact peer host openclaw@${hostVersion}, but ${installedHost.version} was installed.`);
  }
  const installedPlugin = JSON.parse(
    readFileSync(join(consumer, "node_modules", packageJson.name, "package.json"), "utf8")
  );
  if (installedPlugin.name !== packageJson.name || installedPlugin.version !== packageJson.version) {
    throw new Error("Installed plugin identity does not match the packed plugin.");
  }

  console.log(`Installed ${filename} next to openclaw@${hostVersion} with standard npm peer resolution: no ERESOLVE.`);
}

try {
  verifyPeerInstall();
} finally {
  rmSync(workspace, { recursive: true, force: true });
}
