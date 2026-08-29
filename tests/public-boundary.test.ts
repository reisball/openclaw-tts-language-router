import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("public 2026.8.x SDK boundary", () => {
  it("does not import the private-local speech SDK or retain an ambient workaround in source", async () => {
    const sourceRoot = join(process.cwd(), "src");
    const files = ["audio.ts", "config.ts", "constants.ts", "detect.ts", "index.ts", "inbound.ts", "router.ts"];
    const source = await Promise.all(files.map(async (file) => readFile(join(sourceRoot, file), "utf8")));
    expect(source.join("\n")).not.toContain("openclaw/plugin-sdk/speech");
    await expect(readFile(join(sourceRoot, "openclaw-speech.d.ts"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("declares a bounded host range while preserving the exact build provenance", async () => {
    const packageJson = JSON.parse(await readFile(join(process.cwd(), "package.json"), "utf8")) as {
      openclaw: {
        compat: { pluginApi: string; minGatewayVersion: string };
        build: { openclawVersion: string; pluginSdkVersion: string };
      };
      peerDependencies: { openclaw: string };
    };

    const supportedRange = ">=2026.8.1-beta.2 <2026.9.0";
    expect(packageJson.openclaw.compat.pluginApi).toBe(supportedRange);
    expect(packageJson.peerDependencies.openclaw).toBe(supportedRange);
    expect(packageJson.openclaw.compat.minGatewayVersion).toBe("2026.8.1-beta.2");
    expect(packageJson.openclaw.build.openclawVersion).toBe("2026.8.1-beta.2");
    expect(packageJson.openclaw.build.pluginSdkVersion).toBe("2026.8.1-beta.2");
  });
});
