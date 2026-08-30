import assert from "node:assert/strict";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, relative, resolve } from "node:path";

export const BETA3_HOST_VERSION = "2026.8.1-beta.3";
export const PLUGIN_ID = "openclaw-tts-language-router";
export const SPEECH_PROVIDER_ID = "tts-language-router";
export const DOCUMENTED_CONFIG_START = "<!-- beta3-host-contract-config:start -->";
export const DOCUMENTED_CONFIG_END = "<!-- beta3-host-contract-config:end -->";
export const SECRET_ENV_NAMES = Object.freeze([
  "TTS_ROUTER_SMOKE_API_KEY",
  "TTS_ROUTER_SMOKE_TENANT"
]);
export const SECRET_SENTINELS = Object.freeze({
  TTS_ROUTER_SMOKE_API_KEY: "issue4-materialized-api-sentinel",
  TTS_ROUTER_SMOKE_TENANT: "issue4-materialized-tenant-sentinel"
});

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

export function assertPathWithin(parent, candidate, label) {
  assert.equal(isAbsolute(parent), true, `${label} parent must be absolute.`);
  assert.equal(isAbsolute(candidate), true, `${label} must be absolute.`);
  const pathFromParent = relative(resolve(parent), resolve(candidate));
  assert.equal(
    pathFromParent !== "" && !pathFromParent.startsWith("..") && !isAbsolute(pathFromParent),
    true,
    `${label} must stay inside the isolated smoke directory.`
  );
}

export function extractDocumentedConfig(readme) {
  const start = readme.indexOf(DOCUMENTED_CONFIG_START);
  const end = readme.indexOf(DOCUMENTED_CONFIG_END);
  assert.notEqual(start, -1, `README is missing ${DOCUMENTED_CONFIG_START}.`);
  assert.notEqual(end, -1, `README is missing ${DOCUMENTED_CONFIG_END}.`);
  assert.equal(readme.indexOf(DOCUMENTED_CONFIG_START, start + 1), -1, "README contains duplicate config start markers.");
  assert.equal(readme.indexOf(DOCUMENTED_CONFIG_END, end + 1), -1, "README contains duplicate config end markers.");
  assert.equal(end > start, true, "README documented config markers are out of order.");

  const fenced = readme.slice(start + DOCUMENTED_CONFIG_START.length, end).trim();
  const match = /^```json\r?\n([\s\S]+)\r?\n```$/u.exec(fenced);
  assert.ok(match, "README host-contract configuration must be one strict JSON fence.");
  return JSON.parse(match[1]);
}

function documentedPluginEntry(config) {
  assert.equal(isRecord(config), true, "Documented openclaw.json must be an object.");
  const plugins = config.plugins;
  assert.equal(isRecord(plugins), true, "Documented openclaw.json must configure plugins.");
  assert.deepEqual(plugins.allow, [PLUGIN_ID], "Documented plugin allowlist drifted.");
  const entry = plugins.entries?.[PLUGIN_ID];
  assert.equal(isRecord(entry), true, `Documented config must contain plugins.entries.${PLUGIN_ID}.`);
  return entry;
}

export function assertDocumentedConfig(config) {
  const entry = documentedPluginEntry(config);
  assert.equal(entry.enabled, true, "Documented plugin entry must be enabled.");
  assert.deepEqual(entry.hooks, {
    allowConversationAccess: true,
    allowPromptInjection: true
  }, "Documented hook policy drifted.");

  const pluginConfig = entry.config;
  assert.equal(isRecord(pluginConfig), true, "Documented plugin config must be an object.");
  assert.deepEqual(pluginConfig.inboundLanguage, {
    enabled: true,
    agentIds: ["support-agent"]
  }, "Documented inbound-language config drifted.");
  assert.deepEqual(Object.keys(pluginConfig.routes ?? {}).sort(), ["de", "en", "es", "zh", "zh-TW"].sort());
  assert.deepEqual(pluginConfig.fallback, { profile: "multilingual" });

  const profile = pluginConfig.profiles?.multilingual;
  assert.equal(isRecord(profile), true, "Documented multilingual profile is missing.");
  assert.equal(profile.kind, "openai-compatible");
  assert.equal(profile.endpoint, "https://tts.example.invalid/v1/audio/speech");
  assert.deepEqual(profile.apiKey, {
    source: "env",
    provider: "default",
    id: SECRET_ENV_NAMES[0]
  });
  assert.deepEqual(profile.headers?.["x-tenant"], {
    source: "env",
    provider: "default",
    id: SECRET_ENV_NAMES[1]
  });
  assert.deepEqual(config.secrets, {
    providers: {
      default: {
        source: "env",
        allowlist: SECRET_ENV_NAMES
      }
    },
    defaults: { env: "default" }
  }, "Documented synthetic-compatible SecretRef provider drifted.");
  assert.deepEqual(config.tts, {
    auto: "always",
    provider: SPEECH_PROVIDER_ID
  }, "Documented OpenClaw speech-provider selection drifted.");
}

export function disabledInboundConfig(documentedConfig) {
  const config = cloneJson(documentedConfig);
  documentedPluginEntry(config).config.inboundLanguage = { enabled: false };
  return config;
}

export function gatewaySafeConfig(documentedConfig, logFile) {
  const config = cloneJson(documentedConfig);
  config.discovery = { mdns: { mode: "off" } };
  config.models = { catalogRefresh: { enabled: false } };
  config.update = { checkOnStart: false, auto: { enabled: false } };
  config.logging = { file: logFile };
  return config;
}

const BETA3_LIFECYCLE_RUNTIME_SOURCE =
  'return process.platform === "win32" ? path.join(os.homedir(), "AppData", "Local", "OpenClaw", "locks") : "/tmp";';

export function isolateBeta3LifecycleRuntime({ workspace, hostRoot, lifecycleRuntime }) {
  assertPathWithin(workspace, hostRoot, "Gateway host root");
  assertPathWithin(workspace, lifecycleRuntime, "Gateway lifecycle runtime");
  const installedHostRoot = resolve(hostRoot);
  const runtimeRoot = resolve(lifecycleRuntime);
  const distRoot = resolve(installedHostRoot, "dist");
  assertPathWithin(installedHostRoot, distRoot, "Gateway host dist root");
  const coordinatorModules = readdirSync(distRoot)
    .filter((name) => /^state-database-coordinator-[A-Za-z0-9_-]+\.js$/u.test(name));
  assert.equal(coordinatorModules.length, 1, "Exact beta.3 coordinator module inventory drifted.");
  const targets = [
    resolve(distRoot, coordinatorModules[0]),
    resolve(distRoot, "worker", "worker.mjs")
  ];
  const replacement = `return ${JSON.stringify(runtimeRoot)};`;
  const originals = targets.map((target) => {
    assertPathWithin(installedHostRoot, target, "Gateway lifecycle patch target");
    const source = readFileSync(target, "utf8");
    const replacementCount = source.split(BETA3_LIFECYCLE_RUNTIME_SOURCE).length - 1;
    assert.equal(replacementCount, 1, `Exact beta.3 lifecycle runtime source drifted in ${basename(target)}.`);
    return { target, source, patched: source.replace(BETA3_LIFECYCLE_RUNTIME_SOURCE, replacement) };
  });

  const written = [];
  try {
    for (const entry of originals) {
      written.push(entry);
      writeFileSync(entry.target, entry.patched);
    }
  } catch (error) {
    for (const entry of written) writeFileSync(entry.target, entry.source);
    throw error;
  }

  let restored = false;
  return {
    records: originals.map((entry) => ({
      kind: "host-runtime-patch",
      modulePath: entry.target,
      replacementCount: 1,
      runtimeRoot
    })),
    restore() {
      if (restored) return;
      for (const entry of originals) {
        writeFileSync(entry.target, entry.source);
        assert.equal(readFileSync(entry.target, "utf8"), entry.source, `Failed to restore ${basename(entry.target)}.`);
      }
      restored = true;
    }
  };
}

export function assertGatewayIsolationAudit(records, { workspace, hostRoot, lifecycleRuntime }) {
  assert.equal(records.length, 2, "Gateway lifecycle isolation did not patch both exact beta.3 runtimes.");
  for (const record of records) {
    assert.equal(record.kind, "host-runtime-patch", "Gateway lifecycle audit contains an unexpected event.");
    assert.equal(record.replacementCount, 1, "Gateway lifecycle runtime patch count drifted.");
    assert.equal(resolve(record.runtimeRoot), resolve(lifecycleRuntime), "Gateway lifecycle runtime escaped isolation.");
    assertPathWithin(workspace, record.runtimeRoot, "Gateway lifecycle runtime");
    assertPathWithin(hostRoot, record.modulePath, "Gateway lifecycle patched module");
  }
  assert.equal(records.some((record) => basename(record.modulePath) === "worker.mjs"), true);
  assert.equal(
    records.some((record) => /^state-database-coordinator-[A-Za-z0-9_-]+\.js$/u.test(basename(record.modulePath))),
    true
  );
}

export function assertGatewayLifecycleArtifacts(relativeFiles) {
  assert.equal(
    relativeFiles.some((path) => /^openclaw-state-locks(?:-\d+)?[\\/]gateway-lifecycle\..+\.lock\.sqlite$/u.test(path)),
    true,
    "Isolated Gateway did not create its lifecycle coordinator inside the disposable runtime."
  );
}

export function createIsolatedEnvironment({ workspace, baseEnvironment = process.env, materializeSecrets = false }) {
  const paths = {
    home: resolve(workspace, "home"),
    state: resolve(workspace, "state"),
    config: resolve(workspace, "state", "openclaw.json"),
    cache: resolve(workspace, "cache"),
    data: resolve(workspace, "data"),
    temp: resolve(workspace, "temp"),
    npmCache: resolve(workspace, "npm-cache"),
    npmPrefix: resolve(workspace, "npm-prefix"),
    npmUserConfig: resolve(workspace, "npm-user.conf"),
    npmGlobalConfig: resolve(workspace, "npm-global.conf"),
    logFile: resolve(workspace, "logs", "openclaw-smoke.log"),
    lifecycleRuntime: resolve(workspace, "lifecycle-runtime"),
    lifecycleAudit: resolve(workspace, "lifecycle-audit.json")
  };
  for (const [name, path] of Object.entries(paths)) {
    assertPathWithin(workspace, path, name);
  }

  const pathValue = baseEnvironment.PATH ?? baseEnvironment.Path;
  assert.equal(typeof pathValue, "string", "The isolated smoke requires PATH to launch npm.");
  const environment = {
    PATH: pathValue,
    HOME: paths.home,
    USERPROFILE: paths.home,
    LOCALAPPDATA: resolve(paths.home, "AppData", "Local"),
    USER: "openclaw-smoke",
    LOGNAME: "openclaw-smoke",
    LANG: "C.UTF-8",
    TMPDIR: paths.temp,
    TMP: paths.temp,
    TEMP: paths.temp,
    XDG_CONFIG_HOME: resolve(paths.home, ".config"),
    XDG_CACHE_HOME: paths.cache,
    XDG_DATA_HOME: paths.data,
    OPENCLAW_STATE_DIR: paths.state,
    OPENCLAW_CONFIG_PATH: paths.config,
    OPENCLAW_NO_AUTO_UPDATE: "1",
    OPENCLAW_OFFLINE: "1",
    npm_config_cache: paths.npmCache,
    npm_config_prefix: paths.npmPrefix,
    npm_config_userconfig: paths.npmUserConfig,
    npm_config_globalconfig: paths.npmGlobalConfig,
    npm_config_update_notifier: "false",
    npm_config_audit: "false",
    npm_config_fund: "false",
    CI: "1",
    NO_COLOR: "1",
    FORCE_COLOR: "0",
    TERM: "dumb"
  };
  for (const name of ["SystemRoot", "COMSPEC", "PATHEXT"]) {
    if (typeof baseEnvironment[name] === "string") environment[name] = baseEnvironment[name];
  }
  if (materializeSecrets) Object.assign(environment, SECRET_SENTINELS);

  for (const name of Object.keys(environment)) {
    if (name.startsWith("OPENCLAW_") && ![
      "OPENCLAW_STATE_DIR",
      "OPENCLAW_CONFIG_PATH",
      "OPENCLAW_NO_AUTO_UPDATE",
      "OPENCLAW_OFFLINE"
    ].includes(name)) {
      throw new Error(`Unexpected OpenClaw environment variable in isolated smoke: ${name}`);
    }
  }
  return { environment, paths };
}

export function assertPackedManifest(manifest) {
  assert.equal(manifest.id, PLUGIN_ID, "Packed manifest id drifted.");
  assert.deepEqual(manifest.contracts?.speechProviders, [SPEECH_PROVIDER_ID], "Packed speech-provider contract drifted.");
  assert.deepEqual(manifest.configContracts?.secretInputs?.paths, [
    { path: "profiles.*.apiKey", expected: "string" },
    { path: "profiles.*.headers.*", expected: "string" }
  ], "Packed SecretRef input contract drifted.");
  assert.equal(manifest.uiHints?.["profiles.*.apiKey"]?.sensitive, true);
  assert.equal(manifest.uiHints?.["profiles.*.headers.*"]?.sensitive, true);
  assert.equal(manifest.configSchema?.additionalProperties, false);
  assert.deepEqual(manifest.configSchema?.required, ["profiles", "routes", "fallback"]);
}

export function assertColdInventory(report, expectedPluginRoot) {
  assert.equal(report.registry?.source, "persisted", "Cold discovery did not use the persisted plugin registry.");
  assert.deepEqual(report.registry?.diagnostics, []);
  assert.deepEqual(report.diagnostics, []);
  const matches = report.plugins?.filter((plugin) => plugin.id === PLUGIN_ID) ?? [];
  assert.equal(matches.length, 1, "Cold discovery must find exactly one router plugin.");
  const plugin = matches[0];
  assert.equal(plugin.enabled, true);
  assert.equal(plugin.status, "loaded");
  assert.deepEqual(plugin.speechProviderIds, [SPEECH_PROVIDER_ID]);
  assert.deepEqual(plugin.contracts?.speechProviders, [SPEECH_PROVIDER_ID]);
  assert.equal(resolve(plugin.rootDir), resolve(expectedPluginRoot), "Cold discovery did not use the managed packed artifact.");
  assertPathWithin(expectedPluginRoot, plugin.source, "Cold plugin entry");
}

export function assertColdInspect(report, { expectedPluginRoot, expectedArtifact }) {
  assert.equal(report.plugin?.id, PLUGIN_ID);
  assert.equal(report.plugin?.packageName, PLUGIN_ID);
  assert.equal(report.plugin?.imported, false, "Cold inspection unexpectedly imported plugin runtime code.");
  assert.equal(report.plugin?.status, "loaded");
  assert.deepEqual(report.plugin?.speechProviderIds, [SPEECH_PROVIDER_ID]);
  assert.deepEqual(report.plugin?.contracts?.speechProviders, [SPEECH_PROVIDER_ID]);
  assert.deepEqual(report.diagnostics, []);
  assert.deepEqual(report.compatibility, []);
  assert.equal(report.install?.artifactKind, "npm-pack");
  assert.equal(report.install?.artifactFormat, "tgz");
  assert.equal(resolve(report.install?.sourcePath), resolve(expectedArtifact));
  assert.equal(resolve(report.plugin?.rootDir), resolve(expectedPluginRoot));
  assert.equal(resolve(report.install?.installPath), resolve(expectedPluginRoot));
}

export function assertRuntimeInspect(report, hookEnabled) {
  assert.equal(report.plugin?.id, PLUGIN_ID);
  assert.equal(report.plugin?.imported, true, "Runtime inspection did not import the packed plugin.");
  assert.equal(report.plugin?.status, "loaded");
  assert.deepEqual(report.plugin?.speechProviderIds, [SPEECH_PROVIDER_ID]);
  assert.deepEqual(report.capabilities, [{ kind: "speech", ids: [SPEECH_PROVIDER_ID] }]);
  assert.deepEqual(report.typedHooks, hookEnabled ? [{ name: "before_prompt_build" }] : []);
  assert.equal(report.plugin?.hookCount, hookEnabled ? 1 : 0);
  assert.deepEqual(report.diagnostics, []);
  assert.deepEqual(report.compatibility, []);
}

export function assertResolvedSecretAudit(report) {
  assert.equal(report.status, "clean");
  assert.deepEqual(report.resolution, {
    refsChecked: SECRET_ENV_NAMES.length,
    skippedExecRefs: 0,
    resolvabilityComplete: true
  });
  assert.equal(report.summary?.plaintextCount, 0);
  assert.equal(report.summary?.unresolvedRefCount, 0);
  assert.deepEqual(report.findings, []);
}

export function assertUnresolvedSecretAudit(report) {
  assert.equal(report.status, "unresolved");
  assert.equal(report.resolution?.refsChecked, SECRET_ENV_NAMES.length);
  assert.equal(report.resolution?.skippedExecRefs, 0);
  assert.equal(report.summary?.plaintextCount, 0);
  assert.equal(report.summary?.unresolvedRefCount, SECRET_ENV_NAMES.length);
  assert.deepEqual(report.findings?.map((finding) => finding.code), SECRET_ENV_NAMES.map(() => "REF_UNRESOLVED"));
}
