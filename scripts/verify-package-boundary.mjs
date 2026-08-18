import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = process.cwd();
const packDirectory = mkdtempSync(join(tmpdir(), "openclaw-tts-language-router-pack-"));

const forbiddenPaths = [
  /(^|\/)openclaw-speech\.d\.ts$/u,
  /(^|\/)node_modules\//u,
  /(^|\/)\.env(?:\.|$)/u
];
const forbiddenContent = [
  /openclaw\/plugin-sdk\/(?:speech|speech-core|tts-runtime|tts\.runtime|speech-settings)/u,
  /openclaw\/dist\//u,
  /openclaw-speech\.d\.ts/u,
  /(?:from|import\s*\()\s*["'][^"']*\/dist\/[^"']*-[A-Za-z0-9_-]{6,}\.(?:js|d\.ts)["']/u
];
const allowedOpenClawImports = new Set([
  "openclaw/plugin-sdk/core",
  "openclaw/plugin-sdk/plugin-entry"
]);

try {
  const raw = execFileSync("npm", ["pack", "--json", "--pack-destination", packDirectory], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"]
  });
  const packed = JSON.parse(raw);
  const pack = packed[0];
  const files = pack?.files;
  if (!Array.isArray(files) || files.length === 0 || typeof pack?.filename !== "string") {
    throw new Error("npm pack did not report a package artifact with files.");
  }

  execFileSync("tar", ["-xzf", join(packDirectory, pack.filename), "-C", packDirectory], {
    stdio: ["ignore", "pipe", "pipe"]
  });
  const packedRoot = join(packDirectory, "package");

  for (const entry of files) {
    const relativePath = entry.path;
    if (forbiddenPaths.some((pattern) => pattern.test(relativePath))) {
      throw new Error(`Forbidden file would ship: ${relativePath}`);
    }

    const text = readFileSync(join(packedRoot, relativePath), "utf8");
    if (forbiddenContent.some((pattern) => pattern.test(text))) {
      throw new Error(`Forbidden private OpenClaw reference in packed file: ${relativePath}`);
    }

    for (const match of text.matchAll(/(?:from\s*|import\s*\()\s*["'](openclaw\/[^"']+)["']/gu)) {
      const specifier = match[1];
      if (specifier && !allowedOpenClawImports.has(specifier)) {
        throw new Error(`Undocumented OpenClaw import in packed file ${relativePath}: ${specifier}`);
      }
    }
  }

  console.log(`Verified ${files.length} files from the actual npm-packed artifact: public OpenClaw import boundary is clean.`);
} finally {
  rmSync(packDirectory, { recursive: true, force: true });
}
