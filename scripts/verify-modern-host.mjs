import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HOST_TAGS, needsSdkProbe, resolvedHostVersion, validateHostSelector } from "./lib/host-selector.mjs";

import { createIsolatedEnvironment, extractDocumentedConfig, PLUGIN_ID, SPEECH_PROVIDER_ID } from "./lib/beta3-host-contract.mjs";

const selector = validateHostSelector(process.argv[2]);
assert.ok(process.argv.slice(3).every((arg) => arg === "--probe-unadmitted"), "Unknown host-smoke option.");
const version = HOST_TAGS.includes(selector)
  ? resolvedHostVersion(execFileSync("npm", ["view", `openclaw@${selector}`, "version", "--json"], { encoding: "utf8", timeout: 30_000 }))
  : selector;
const root = process.cwd();
const packageJson = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const sdkProbe = needsSdkProbe(version, packageJson.peerDependencies.openclaw, process.argv.includes("--probe-unadmitted"));
console.log(`OpenClaw ${selector} → ${version}: ${sdkProbe ? "SDK/runtime probe only; NOT admitted by package metadata" : "normal managed package installation"}`);
const workspace = mkdtempSync(join(tmpdir(), "openclaw-tts-router-modern-host-"));

try {
  const { environment, paths } = createIsolatedEnvironment({ workspace, materializeSecrets: true });
  mkdirSync(paths.temp, { recursive: true });
  const env = {
    ...environment,
    OPENCLAW_DISABLE_COMPILE_CACHE: "1"
  };
  const run = (command, args, cwd = workspace) => execFileSync(command, args, {
    cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 180_000
  });
  const [packed] = JSON.parse(run("npm", ["pack", "--json", "--pack-destination", workspace], root));
  const artifact = join(workspace, packed.filename);
  writeFileSync(join(workspace, "package.json"), JSON.stringify({ name: "modern-host-smoke", private: true }));
  let pluginRoot;
  if (sdkProbe) {
    // Unadmitted betas are deliberate SDK probes, not successful consumer installs.
    // Keep host/consumer installs separate to avoid overriding the peer contract.
    run("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund", "--save-exact", `openclaw@${version}`]);
    const consumer = join(workspace, "probe-consumer");
    mkdirSync(consumer);
    writeFileSync(join(consumer, "package.json"), JSON.stringify({ name: "sdk-probe-consumer", private: true }));
    run("npm", ["install", "--omit=peer", "--ignore-scripts", "--no-audit", "--no-fund", artifact], consumer);
    symlinkSync(join(workspace, "node_modules", "openclaw"), join(consumer, "node_modules", "openclaw"), "dir");
    pluginRoot = join(consumer, "node_modules", PLUGIN_ID);
  } else {
    run("npm", ["install", "--no-audit", "--no-fund", "--save-exact", `openclaw@${version}`, artifact]);
  }
  const host = join(workspace, "node_modules", "openclaw");
  assert.equal(JSON.parse(readFileSync(join(host, "package.json"), "utf8")).version, version);

  const cli = (...args) => run(process.execPath, [join(host, "openclaw.mjs"), ...args]);
  const config = extractDocumentedConfig(readFileSync(join(root, "docs", "configuration.md"), "utf8"));
  // Avoid querying any developer's default Gateway during runtime inspection.
  config.gateway = { mode: "local", bind: "loopback", port: 1 };
  config.logging = { file: join(workspace, "openclaw.log") };
  const writeConfig = () => writeFileSync(paths.config, JSON.stringify(config), { mode: 0o600 });
  mkdirSync(paths.state, { recursive: true });
  if (sdkProbe) config.plugins.load = { paths: [pluginRoot] };
  writeConfig();
  if (!sdkProbe) cli("plugins", "install", `npm-pack:${artifact}`, "--force", "--accept-capabilities");

  assert.match(cli("tts-language-router", "download-model", "--help"), /Download and verify the optional lid-lite-608 model/u);
  const validate = () => assert.equal(JSON.parse(cli("config", "validate", "--json")).valid, true);
  validate();
  const inspect = (...args) => JSON.parse(cli("plugins", "inspect", PLUGIN_ID, "--json", ...args));
  const cold = inspect();
  assert.equal(cold.plugin.id, PLUGIN_ID);
  if (!sdkProbe) {
    assert.equal(cold.install.artifactKind, "npm-pack");
    assert.equal(cold.install.sourcePath, artifact);
  }

  const verifyRuntime = (hooks) => {
    const report = inspect("--runtime");
    assert.equal(report.plugin.status, "loaded");
    assert.equal(report.plugin.imported, true);
    assert.deepEqual(report.plugin.speechProviderIds, [SPEECH_PROVIDER_ID]);
    assert.deepEqual(report.typedHooks.map(({ name }) => name), hooks);
  };
  verifyRuntime(["before_prompt_build"]);

  // Preserve any plugin installer changes to the persisted config.
  const installed = JSON.parse(readFileSync(paths.config, "utf8"));
  const entry = installed.plugins.entries[PLUGIN_ID];
  delete entry.config.inboundLanguage;
  delete entry.hooks;
  writeFileSync(paths.config, JSON.stringify(installed), { mode: 0o600 });
  validate();
  verifyRuntime([]);

  // Validate the exact speech-only quickstart while keeping installer metadata.
  const setup = readFileSync(join(root, "docs", "setup.md"), "utf8");
  const quickstartSection = setup.split("### 2. Configure speech routing")[1]?.split("### 3.")[0];
  const quickstartFence = quickstartSection?.match(/\n```json\n([\s\S]+?)\n```\n/);
  assert.ok(quickstartFence, "Setup guide speech-routing quickstart must include a JSON configuration.");
  const quickstart = JSON.parse(quickstartFence[1]);
  installed.plugins.allow = quickstart.plugins.allow;
  installed.plugins.entries[PLUGIN_ID] = quickstart.plugins.entries[PLUGIN_ID];
  installed.tts = quickstart.tts;
  writeFileSync(paths.config, JSON.stringify(installed), { mode: 0o600 });
  validate();
  verifyRuntime([]);
  // The host's own TTS provider stays selected in inbound-only mode.
  installed.tts = { ...installed.tts, provider: "openai" };
  installed.plugins.entries[PLUGIN_ID] = {
    enabled: true,
    hooks: { allowConversationAccess: true, allowPromptModification: true },
    config: { languageDetector: "lid-lite-608", inboundLanguage: { enabled: true, agentIds: ["voice-agent"] } }
  };
  writeFileSync(paths.config, JSON.stringify(installed), { mode: 0o600 });
  validate();
  verifyRuntime(["before_prompt_build"]);
  assert.equal(JSON.parse(readFileSync(paths.config, "utf8")).tts.provider, "openai");

  console.log(`Verified ${packed.filename} on OpenClaw ${version}: ${sdkProbe ? "SDK/runtime probe (no package-admission claim)" : "managed install"}, configuration, speech provider and optional hook.`);
} finally {
  rmSync(workspace, { recursive: true, force: true });
}
