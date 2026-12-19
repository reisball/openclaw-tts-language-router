import process from "node:process";
import { describe, expect, it } from "vitest";
import { createIsolatedEnvironment } from "../scripts/lib/beta3-host-contract.mjs";
import { resolveHostSelector, needsSdkProbe, resolvedHostVersion, validateHostSelector } from "../scripts/lib/host-selector.mjs";

describe("daily host selectors", () => {
  it.each(["latest", "beta", "extended-stable", "2026.12.16", "2026.12.18-beta.2"])("accepts %s", (selector) => {
    expect(validateHostSelector(selector)).toBe(selector);
  });
  it.each([undefined, "", "--force", "next", "2026.12", "latest; echo bad", "v2026.12.16"])("rejects ambiguous or invalid selector %s", (selector) => {
    expect(() => validateHostSelector(selector)).toThrow();
  });
  it("requires one exact version from a registry tag", () => {
    expect(resolvedHostVersion('"2026.12.18-beta.2"')).toBe("2026.12.18-beta.2");
    for (const raw of ['["2026.12.16"]', '"latest"', '{}', 'not json']) expect(() => resolvedHostVersion(raw)).toThrow();
  });
  it("resolves tags using the supplied isolated workspace and environment", () => {
    const { environment: env, paths } = createIsolatedEnvironment({ workspace: "/isolated", baseEnvironment: {
      PATH: process.env.PATH, HOME: "/caller", npm_config_registry: "https://wrong.invalid/", npm_config_cache: "/caller/cache"
    } });
    expect(env.npm_config_registry).toBeUndefined();
    expect(env.HOME).toBe(paths.home);
    expect(env.npm_config_cache).toBe(paths.npmCache);
    const calls = [];
    const execute = (...args) => { calls.push(args); return '"2026.12.16"'; };
    expect(resolveHostSelector("latest", { workspace: "/isolated", env }, execute)).toBe("2026.12.16");
    expect(calls).toEqual([["npm", ["view", "openclaw@latest", "version", "--json"], {
      cwd: "/isolated", env, encoding: "utf8", timeout: 30_000
    }]]);
    expect(resolveHostSelector("2026.12.16", { workspace: "/isolated", env }, execute)).toBe("2026.12.16");
    expect(calls).toHaveLength(1);
  });
  it("rejects excluded stable releases even when an SDK probe was requested", () => {
    expect(() => needsSdkProbe("2026.11.12", ">=2026.11.13", true)).toThrow();
  });
  it("separates unadmitted SDK probes from real package admission", () => {
    const range = ">=2026.11.13 || >=2026.12.6-beta.1 <2026.12.6";
    expect(needsSdkProbe("2026.12.16", range, true)).toBe(false);
    expect(needsSdkProbe("2026.12.6-beta.2", range, true)).toBe(false);
    expect(needsSdkProbe("2026.12.18-beta.2", range, true)).toBe(true);
    expect(() => needsSdkProbe("2026.12.18-beta.2", range, false)).toThrow("outside the declared peer range");
  });
});
