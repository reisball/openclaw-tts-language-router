import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("public 2026.8.x/2026.9.x SDK boundary", () => {
  it("does not import the private-local speech SDK or retain an ambient workaround in source", async () => {
    const sourceRoot = join(process.cwd(), "src");
    const files = ["audio.ts", "config.ts", "constants.ts", "detect.ts", "index.ts", "inbound.ts", "router.ts", "transcode.ts"];
    const source = await Promise.all(files.map(async (file) => readFile(join(sourceRoot, file), "utf8")));
    expect(source.join("\n")).not.toContain("openclaw/plugin-sdk/speech");
    await expect(readFile(join(sourceRoot, "openclaw-speech.d.ts"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("keeps every OpenClaw import on the documented public plugin SDK entrypoints", async () => {
    const sourceRoot = join(process.cwd(), "src");
    const files = ["audio.ts", "config.ts", "constants.ts", "detect.ts", "index.ts", "inbound.ts", "router.ts", "transcode.ts"];
    const source = (await Promise.all(files.map(async (file) => readFile(join(sourceRoot, file), "utf8")))).join("\n");
    const imported = [...source.matchAll(/from\s*["'](openclaw\/[^"']+)["']/gu)].map((match) => match[1]);
    expect(imported).toHaveLength(2);
    expect(new Set(imported)).toEqual(new Set(["openclaw/plugin-sdk/plugin-entry", "openclaw/plugin-sdk/core"]));
  });

  it("declares a bounded host range while preserving the exact build provenance", async () => {
    const packageJson = JSON.parse(await readFile(join(process.cwd(), "package.json"), "utf8")) as {
      openclaw: {
        compat: { pluginApi: string; minGatewayVersion: string };
        build: { openclawVersion: string; pluginSdkVersion: string };
      };
      peerDependencies: { openclaw: string };
      devDependencies: { openclaw: string };
    };

    // The OpenClaw plugin API comparator only supports a contiguous range.
    // The independent npm peer range below retains the narrower tested versions.
    const supportedRange = ">=2026.8.1-beta.2";
    expect(packageJson.openclaw.compat.pluginApi).toBe(supportedRange);
    expect(packageJson.peerDependencies.openclaw).toBe(">=2026.8.1-beta.2 <2026.9.0 || 2026.9.1-beta.1 || 2026.12.1-beta.4 || >=2026.11.13 || >=2026.12.6-beta.1 <2026.12.6");
    expect(packageJson.openclaw.compat.minGatewayVersion).toBe("2026.8.1-beta.2");
    expect(packageJson.openclaw.build.openclawVersion).toBe("2026.9.1-beta.1");
    expect(packageJson.openclaw.build.pluginSdkVersion).toBe("2026.9.1-beta.1");
    expect(packageJson.devDependencies.openclaw).toBe("2026.9.1-beta.1");
  });

  it("declares an npm peer range whose standard SemVer semantics admit newer stable hosts and retain legacy peers", async () => {
    const packageJson = JSON.parse(await readFile(join(process.cwd(), "package.json"), "utf8")) as {
      peerDependencies: { openclaw: string };
    };
    const { satisfies } = await import("semver");

    // npm resolves peers with standard node-semver, where a prerelease only
    // satisfies a comparator sharing its [major, minor, patch] tuple. A single
    // bounded range therefore cannot admit both the 2026.8.1-beta line and the
    // 2026.9.1-beta.1 host; the union pins the tested 2026.9 prerelease
    // exactly instead of widening to unrelated 2026.9.x prereleases.
    const admitted = ["2026.8.1-beta.2", "2026.8.1-beta.3", "2026.9.1-beta.1", "2026.11.13", "2026.12.1-beta.4", "2026.12.1", "2026.12.2", "2026.12.3", "2026.12.4", "2026.12.6-beta.1", "2026.12.6-beta.2", "2026.12.6-rc.1", "2026.12.6", "2027.0.0"];
    const excluded = [
      "2026.8.1-beta.1",
      "2026.9.0",
      "2026.9.1-beta.2",
      "2026.9.1",
      "2026.10.0-beta.1",
      "2026.10.0",
      "2026.11.12",
      "2026.12.1-beta.3",
      "2026.12.1-beta.5",
      "2026.12.2-beta.1",
      "2026.12.3-beta.1",
      "2026.12.6-beta.0",
      "2026.12.7-beta.1",
      "2027.0.0-beta.1"
    ];
    for (const version of admitted) {
      expect(satisfies(version, packageJson.peerDependencies.openclaw), `${version} must satisfy the npm peer range`).toBe(true);
    }
    for (const version of excluded) {
      expect(satisfies(version, packageJson.peerDependencies.openclaw), `${version} must not satisfy the npm peer range`).toBe(false);
    }
  });

  it("keeps package-lock.json root peer metadata synchronized with package.json", async () => {
    const packageJson = JSON.parse(await readFile(join(process.cwd(), "package.json"), "utf8")) as {
      peerDependencies: { openclaw: string };
    };
    const lockfile = JSON.parse(await readFile(join(process.cwd(), "package-lock.json"), "utf8")) as {
      packages?: Record<string, { peerDependencies?: { openclaw?: string } }>;
    };

    expect(lockfile.packages?.[""]?.peerDependencies?.openclaw).toBe(packageJson.peerDependencies.openclaw);
  });

  it("builds and resolves against the exact 2026.9.1-beta.1 development SDK", async () => {
    const lockfile = JSON.parse(await readFile(join(process.cwd(), "package-lock.json"), "utf8")) as {
      packages?: Record<string, { version?: string }>;
    };
    const sdk = lockfile.packages?.["node_modules/openclaw"];
    expect(sdk?.version).toBe("2026.9.1-beta.1");

    const entryModule = await import("openclaw/plugin-sdk/plugin-entry");
    expect(entryModule.definePluginEntry).toBeTypeOf("function");
    const coreDeclaration = await readFile(join(process.cwd(), "node_modules", "openclaw", "dist", "plugin-sdk", "core.d.ts"), "utf8");
    expect(coreDeclaration).toContain("SpeechProviderPlugin");
  });
});
