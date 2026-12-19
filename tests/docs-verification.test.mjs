import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { verifyDocumentation } from "../scripts/lib/docs-verification.mjs";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const temporary = [];

function fixture(markdown, extra = {}) {
  const root = mkdtempSync(join(tmpdir(), "router-docs-"));
  temporary.push(root);
  mkdirSync(join(root, "docs"));
  writeFileSync(join(root, "openclaw.plugin.json"), readFileSync(join(repository, "openclaw.plugin.json")));
  for (const [file, contents] of Object.entries({ "README.md": markdown, ...extra })) {
    writeFileSync(join(root, file), contents);
  }
  return root;
}

function check(markdown, extra) {
  return verifyDocumentation({ root: fixture(markdown, extra) });
}

afterEach(() => {
  vi.unstubAllGlobals();
  for (const root of temporary.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("offline documentation verification", () => {
  it("verifies the real public documentation corpus without network access", () => {
    vi.stubGlobal("fetch", () => { throw new Error("network forbidden"); });
    const result = verifyDocumentation({ root: repository });
    expect(result.errors).toEqual([]);
    expect(result.files).toBeGreaterThanOrEqual(7);
    expect(result.jsonExamples).toBeGreaterThanOrEqual(4);
    expect(result.configurations).toBeGreaterThanOrEqual(3);
  });

  it("resolves relative, root-relative, reference and same-repository GitHub links locally", () => {
    const result = check([
      "[local](docs/page.md#hello-world)",
      "[root](/docs/page.md#hello-world)",
      "[reference][page] and [page]",
      "[same repo](https://github.com/reisball/openclaw-tts-language-router/blob/main/docs/page.md#hello-world)",
      "[page]: docs/page.md#hello-world"
    ].join("\n\n"), { "docs/page.md": "# Hello world" });
    expect(result.errors).toEqual([]);
  });

  it("uses GitHub slugs for Unicode, punctuation, formatting, entities and duplicate headings", () => {
    const headings = "# Über **Café** `API`!\n# Über **Café** `API`!\n# Fish &amp; Chips\n# [A link](https://example.invalid)";
    const result = check([
      headings,
      "[one](#über-café-api)",
      "[two](#über-café-api-1)",
      "[entity](#fish--chips)",
      "[link](#a-link)",
      "[encoded](#%C3%BCber-caf%C3%A9-api)"
    ].join("\n\n"));
    expect(result.errors).toEqual([]);
  });

  it("ignores fake links and references inside fenced and inline code, and escaped brackets", () => {
    expect(check([
      "`[fake](missing.md) [fake][missing]`",
      "```md\n[fake](missing.md)\n[fake][missing]\n```",
      "\\[fake][missing]",
      "Plain [Audio] and [a bracket] are not declared links."
    ].join("\n\n")).errors).toEqual([]);
  });

  it.each([
    ["[missing](missing.md)", "ENOENT"],
    ["# Existing\n\n[missing](#no-such-heading)", "missing Markdown fragment"],
    ["[missing](https://github.com/reisball/openclaw-tts-language-router/blob/main/docs/no.md)", "ENOENT"],
    ["[missing][no-definition]", "dangling reference"],
    ["[missing][]", "dangling reference"],
    ["[**formatted**][missing]", "dangling reference"],
    ["![image][missing]", "dangling reference"],
    ["[missing](https://[broken)", "Invalid URL"],
    ["[bad](docs/%zz.md)", "URI malformed"]
  ])("rejects %s", (source, diagnostic) => {
    expect(check(source).errors.join("\n")).toContain(diagnostic);
  });

  it.each([
    "../outside.md",
    "%2e%2e/outside.md",
    "/../outside.md",
    "https://github.com/reisball/openclaw-tts-language-router/blob/main/../outside.md"
  ])("rejects repository path escape %s", (href) => {
    expect(check(`[escape](${href})`).errors.join("\n")).toContain("escapes repository root");
  });

  it("rejects symlink targets outside the repository", () => {
    const root = fixture("[escape](docs/outside.md)");
    const outside = fixture("# Outside");
    symlinkSync(join(outside, "README.md"), join(root, "docs/outside.md"));
    expect(verifyDocumentation({ root }).errors.join("\n")).toContain("escapes repository root");
  });

  it("checks external URL syntax but not reachability or external fragments", () => {
    vi.stubGlobal("fetch", () => { throw new Error("network forbidden"); });
    expect(check("[external](https://offline.example.invalid/no-file#absent)").errors).toEqual([]);
  });

  it("validates JSON syntax in nested fences while allowing intentional partial snippets", () => {
    expect(check('> ```json\n> {"inboundLanguage":{"enabled":false}}\n> ```\n\n```json\n{"voiceNoteResponseFormat":"wav"}\n```').errors).toEqual([]);
    expect(check('```json\n{"broken": }\n```').errors.join("\n")).toContain("malformed JSON");
  });

  it("validates explicit complete plugin configs with the manifest schema", () => {
    const example = (config) => `\`\`\`json\n${JSON.stringify({ plugins: { entries: { "openclaw-tts-language-router": { config } } } })}\n\`\`\``;
    expect(check(example({ inboundLanguage: { enabled: true, agentIds: ["main"] } })).errors).toEqual([]);
    expect(check(example({ languageDetector: "typo" })).errors.join("\n")).toContain("configSchema");
    expect(check(example({ profiles: {} })).errors.join("\n")).toContain("configSchema");
    expect(check(example(null)).errors.join("\n")).toContain("configSchema");
  });
});
