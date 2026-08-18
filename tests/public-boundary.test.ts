import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("public beta SDK boundary", () => {
  it("does not import the private-local speech SDK or retain an ambient workaround in source", async () => {
    const sourceRoot = join(process.cwd(), "src");
    const files = ["config.ts", "constants.ts", "detect.ts", "index.ts", "inbound.ts", "router.ts"];
    const source = await Promise.all(files.map(async (file) => readFile(join(sourceRoot, file), "utf8")));
    expect(source.join("\n")).not.toContain("openclaw/plugin-sdk/speech");
    await expect(readFile(join(sourceRoot, "openclaw-speech.d.ts"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });
});
