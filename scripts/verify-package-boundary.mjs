import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const raw = execFileSync("npm", ["pack", "--dry-run", "--json"], {
  cwd: root,
  encoding: "utf8",
  stdio: ["ignore", "pipe", "pipe"]
});
const packed = JSON.parse(raw);
const files = packed[0]?.files;
if (!Array.isArray(files) || files.length === 0) {
  throw new Error("npm pack --dry-run did not report package contents.");
}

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

for (const entry of files) {
  const relativePath = entry.path;
  if (forbiddenPaths.some((pattern) => pattern.test(relativePath))) {
    throw new Error(`Forbidden file would ship: ${relativePath}`);
  }

  const text = readFileSync(join(root, relativePath), "utf8");
  if (forbiddenContent.some((pattern) => pattern.test(text))) {
    throw new Error(`Forbidden private OpenClaw reference in shipped file: ${relativePath}`);
  }

  for (const match of text.matchAll(/(?:from\s*|import\s*\()\s*["'](openclaw\/[^"']+)["']/gu)) {
    const specifier = match[1];
    if (specifier && !allowedOpenClawImports.has(specifier)) {
      throw new Error(`Undocumented OpenClaw import in shipped file ${relativePath}: ${specifier}`);
    }
  }
}

console.log(`Verified ${files.length} shipped files: public OpenClaw import boundary is clean.`);
