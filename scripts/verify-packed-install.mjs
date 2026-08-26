import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Proves the exact artifact `npm pack` produces is installable through the
 * documented tarball flow and exposes the runtime entry points OpenClaw needs.
 * Peer installation is omitted so the smoke test stays local and offline-safe.
 */
const root = process.cwd();
const packageJson = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const workspace = mkdtempSync(join(tmpdir(), "openclaw-tts-language-router-install-"));

const requiredFiles = [
  "dist/index.js",
  "dist/index.d.ts",
  "openclaw.plugin.json",
  "README.md",
  "LICENSE",
  "CHANGELOG.md"
];

function run(command, args, cwd) {
  return execFileSync(command, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

try {
  const packed = JSON.parse(run("npm", ["pack", "--json", "--pack-destination", workspace], root));
  const filename = packed[0]?.filename;
  const packedFiles = new Set((packed[0]?.files ?? []).map((entry) => entry.path));
  if (typeof filename !== "string") throw new Error("npm pack did not report a package artifact.");

  for (const file of requiredFiles) {
    if (!packedFiles.has(file)) throw new Error(`Packed artifact is missing a required file: ${file}`);
  }

  const consumer = join(workspace, "consumer");
  mkdirSync(consumer);
  writeFileSync(join(consumer, "package.json"), `${JSON.stringify({ name: "packed-install-smoke", version: "0.0.0", private: true, type: "module" }, null, 2)}\n`);
  run("npm", ["install", "--omit=peer", "--ignore-scripts", "--no-audit", "--no-fund", "--no-package-lock", join(workspace, filename)], consumer);

  const installed = join(consumer, "node_modules", packageJson.name);
  const require = createRequire(join(consumer, "package.json"));
  const entry = require.resolve(packageJson.name);
  const expectedEntry = join(installed, "dist", "index.js");
  if (realpathSync(entry) !== realpathSync(expectedEntry)) {
    throw new Error(`Installed package entry resolved to an unexpected path: ${entry}`);
  }

  // Compiled output must already be JavaScript: parse it without executing it,
  // because running the entry would require the OpenClaw peer host.
  run("node", ["--check", entry], consumer);

  const declaration = readFileSync(join(installed, "dist", "index.d.ts"), "utf8");
  if (!declaration.includes("createLanguageRouterProvider")) {
    throw new Error("Installed declarations do not describe the router provider entry point.");
  }

  const manifest = JSON.parse(readFileSync(join(installed, "openclaw.plugin.json"), "utf8"));
  if (manifest.id !== packageJson.name) {
    throw new Error(`Installed manifest id "${manifest.id}" does not match package name "${packageJson.name}".`);
  }

  for (const file of requiredFiles) {
    if (readFileSync(join(installed, file), "utf8").length === 0) {
      throw new Error(`Installed package file is empty: ${file}`);
    }
  }

  console.log(`Installed ${filename} from the packed artifact: entry, declarations, manifest, and docs are present.`);
} finally {
  rmSync(workspace, { recursive: true, force: true });
}
