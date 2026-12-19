import { describe, expect, it } from "vitest";
import { needsSdkProbe, resolvedHostVersion, validateHostSelector } from "../scripts/lib/host-selector.mjs";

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
  it("separates unadmitted SDK probes from real package admission", () => {
    const range = ">=2026.11.13 || >=2026.12.6-beta.1 <2026.12.6";
    expect(needsSdkProbe("2026.12.16", range, true)).toBe(false);
    expect(needsSdkProbe("2026.12.6-beta.2", range, true)).toBe(false);
    expect(needsSdkProbe("2026.12.18-beta.2", range, true)).toBe(true);
    expect(() => needsSdkProbe("2026.12.18-beta.2", range, false)).toThrow("outside the declared peer range");
  });
});
