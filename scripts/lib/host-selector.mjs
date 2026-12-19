import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import semver from "semver";

export const HOST_TAGS = ["latest", "extended-stable", "beta"];

export function validateHostSelector(selector) {
  assert.ok(typeof selector === "string" && (HOST_TAGS.includes(selector) || semver.valid(selector) === selector),
    "Pass an exact OpenClaw version or latest, extended-stable, beta.");
  return selector;
}

export function resolvedHostVersion(output) {
  const version = JSON.parse(output);
  assert.equal(typeof version, "string", "npm must return one exact OpenClaw version.");
  assert.equal(semver.valid(version), version, "npm must return a valid exact OpenClaw version.");
  return version;
}

export function resolveHostSelector(selector, { workspace, env }, execute = execFileSync) {
  return HOST_TAGS.includes(selector)
    ? resolvedHostVersion(execute("npm", ["view", `openclaw@${selector}`, "version", "--json"], {
      cwd: workspace, env, encoding: "utf8", timeout: 30_000
    }))
    : selector;
}

export function needsSdkProbe(version, range, probeUnadmitted) {
  const admitted = semver.satisfies(version, range);
  assert.ok(admitted || (probeUnadmitted && semver.prerelease(version) !== null),
    `OpenClaw ${version} is outside the declared peer range; use --probe-unadmitted for an SDK-only probe.`);
  return !admitted;
}
