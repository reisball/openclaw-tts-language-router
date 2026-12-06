import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  ftruncateSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { TextDecoder } from "node:util";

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

export function extractDocumentedConfig(markdown) {
  const start = markdown.indexOf(DOCUMENTED_CONFIG_START);
  const end = markdown.indexOf(DOCUMENTED_CONFIG_END);
  assert.notEqual(start, -1, `Configuration reference is missing ${DOCUMENTED_CONFIG_START}.`);
  assert.notEqual(end, -1, `Configuration reference is missing ${DOCUMENTED_CONFIG_END}.`);
  assert.equal(markdown.indexOf(DOCUMENTED_CONFIG_START, start + 1), -1, "Configuration reference contains duplicate config start markers.");
  assert.equal(markdown.indexOf(DOCUMENTED_CONFIG_END, end + 1), -1, "Configuration reference contains duplicate config end markers.");
  assert.equal(end > start, true, "Configuration reference documented config markers are out of order.");

  const fenced = markdown.slice(start + DOCUMENTED_CONFIG_START.length, end).trim();
  const match = /^```json\r?\n([\s\S]+)\r?\n```$/u.exec(fenced);
  assert.ok(match, "Configuration reference host-contract configuration must be one strict JSON fence.");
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
    allowPromptModification: true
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

export const BETA3_LIFECYCLE_RUNTIME_SOURCE =
  'return process.platform === "win32" ? path.join(os.homedir(), "AppData", "Local", "OpenClaw", "locks") : "/tmp";';

export const BETA3_COORDINATOR_ACQUIRE_SOURCE =
  "database.exec(`PRAGMA busy_timeout = ${busyTimeoutMs}; BEGIN EXCLUSIVE;`);";
const BETA3_COORDINATOR_PROOF_TABLE = "openclaw_host_contract_lifecycle_proof";
const BETA3_COORDINATOR_PROOF_CONTRACT = "issue-4-beta3-host-contract";
const BETA3_COORDINATOR_PROOF_PURPOSE = "real-gateway-lifecycle-coordinator";
const BETA3_COORDINATOR_ACQUIRE_REPLACEMENT =
  "database.exec(`CREATE TABLE IF NOT EXISTS openclaw_host_contract_lifecycle_proof (contract TEXT PRIMARY KEY, host_version TEXT NOT NULL, purpose TEXT NOT NULL) STRICT; INSERT OR REPLACE INTO openclaw_host_contract_lifecycle_proof (contract, host_version, purpose) VALUES ('issue-4-beta3-host-contract', '2026.8.1-beta.3', 'real-gateway-lifecycle-coordinator'); PRAGMA busy_timeout = ${busyTimeoutMs}; BEGIN EXCLUSIVE;`);";

export const BETA3_LIFECYCLE_SOURCE_PROVENANCE = Object.freeze([
  Object.freeze({
    relativePath: "dist/state-database-coordinator-acRo2YYG.js",
    byteLength: 7153,
    sha256: "6544cdfbe9a4132bed0c9f1208f47c6c44980fff0497ccdf40ccffb4e463feb7",
    patches: Object.freeze(["runtime"])
  }),
  Object.freeze({
    relativePath: "dist/node-sqlite-D_vpPtoT.js",
    byteLength: 15515,
    sha256: "af08509545429d42d7c86711f0124efa8eba15746f7f82950840c7ea662de740",
    patches: Object.freeze(["proof"])
  }),
  Object.freeze({
    relativePath: "dist/worker/worker.mjs",
    byteLength: 69281338,
    sha256: "f3ffe6338846c441bc6e050c77ccb4be26d67514b763a2dfb2ad77e0b8201696",
    patches: Object.freeze(["runtime", "proof"])
  })
]);

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function sameFileIdentity(left, right) {
  return left.dev === right.dev && left.ino === right.ino;
}

function assertSingleLinkRegularFile(metadata, label) {
  assert.equal(metadata.isFile(), true, `${label} must be a regular file.`);
  assert.equal(metadata.nlink, 1, `${label} must have exactly one hard link.`);
}

function assertRealDirectoryWithin(parent, candidate, label) {
  assertPathWithin(parent, candidate, label);
  const candidateMetadata = lstatSync(candidate);
  assert.equal(candidateMetadata.isSymbolicLink(), false, `${label} must not be a symbolic link.`);
  assert.equal(candidateMetadata.isDirectory(), true, `${label} must be a real directory.`);
  const realParent = realpathSync(parent);
  const realCandidate = realpathSync(candidate);
  assertPathWithin(realParent, realCandidate, `${label} real path`);
  return realCandidate;
}

function assertRegularRealFileWithin(parent, candidate, label, expectedIdentity) {
  assertPathWithin(parent, candidate, label);
  const linkMetadata = lstatSync(candidate);
  assert.equal(linkMetadata.isSymbolicLink(), false, `${label} must not be a symbolic link.`);
  assertSingleLinkRegularFile(linkMetadata, label);
  const realParent = realpathSync(parent);
  const realCandidate = realpathSync(candidate);
  assertPathWithin(realParent, realCandidate, `${label} real path`);
  const metadata = statSync(realCandidate);
  assertSingleLinkRegularFile(metadata, `${label} real path`);
  assert.equal(sameFileIdentity(linkMetadata, metadata), true, `${label} identity changed during validation.`);
  if (expectedIdentity) {
    assert.equal(sameFileIdentity(metadata, expectedIdentity), true, `${label} identity changed after the source contract was validated.`);
  }
  return { realPath: realCandidate, metadata };
}

function readVerifiedFile(parent, candidate, label, expectedIdentity) {
  const verified = assertRegularRealFileWithin(parent, candidate, label, expectedIdentity);
  const descriptor = openSync(verified.realPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const openedMetadata = fstatSync(descriptor);
    assertSingleLinkRegularFile(openedMetadata, `${label} opened identity`);
    assert.equal(sameFileIdentity(openedMetadata, verified.metadata), true, `${label} identity changed before read.`);
    const bytes = readFileSync(descriptor);
    const afterRead = assertRegularRealFileWithin(parent, candidate, label, openedMetadata);
    assert.equal(sameFileIdentity(afterRead.metadata, openedMetadata), true, `${label} identity changed during read.`);
    return { bytes, identity: openedMetadata, realPath: verified.realPath };
  } finally {
    closeSync(descriptor);
  }
}

function writeVerifiedFile(parent, candidate, bytes, label, expectedIdentity) {
  const verified = assertRegularRealFileWithin(parent, candidate, label, expectedIdentity);
  const descriptor = openSync(verified.realPath, constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const openedMetadata = fstatSync(descriptor);
    assertSingleLinkRegularFile(openedMetadata, `${label} opened identity`);
    assert.equal(sameFileIdentity(openedMetadata, verified.metadata), true, `${label} identity changed before write.`);
    ftruncateSync(descriptor, 0);
    writeFileSync(descriptor, bytes);
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
  const written = readVerifiedFile(parent, candidate, label, expectedIdentity);
  assert.equal(written.bytes.equals(bytes), true, `${label} bytes did not match the requested write.`);
}

function decodeExactUtf8(bytes, label) {
  let source;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (error) {
    throw new Error(`${label} is not valid UTF-8.`, { cause: error });
  }
  assert.equal(Buffer.from(source, "utf8").equals(bytes), true, `${label} did not round-trip as exact UTF-8 bytes.`);
  return source;
}

function replaceExactlyOnce(source, needle, replacement, label) {
  const replacementCount = source.split(needle).length - 1;
  assert.equal(replacementCount, 1, `${label} source contract drifted.`);
  return source.replace(needle, replacement);
}

export function isolateBeta3LifecycleRuntime({
  workspace,
  hostRoot,
  lifecycleRuntime,
  provenance = BETA3_LIFECYCLE_SOURCE_PROVENANCE
}) {
  assertPathWithin(workspace, hostRoot, "Gateway host root");
  assertPathWithin(workspace, lifecycleRuntime, "Gateway lifecycle runtime");
  const installedHostRoot = assertRealDirectoryWithin(workspace, hostRoot, "Gateway host root");
  const runtimeRoot = assertRealDirectoryWithin(workspace, lifecycleRuntime, "Gateway lifecycle runtime");
  const distRoot = resolve(installedHostRoot, "dist");
  assertRealDirectoryWithin(installedHostRoot, distRoot, "Gateway host dist root");
  assert.deepEqual(
    readdirSync(distRoot).filter((name) => /^state-database-coordinator-[A-Za-z0-9_-]+\.js$/u.test(name)),
    [basename(provenance.find((entry) => entry.patches.includes("runtime") && entry.relativePath.includes("state-database-coordinator-"))?.relativePath ?? "")],
    "Exact beta.3 coordinator module inventory drifted."
  );
  const replacement = `return ${JSON.stringify(runtimeRoot)};`;
  const originals = provenance.map((expected) => {
    const target = resolve(installedHostRoot, expected.relativePath);
    const label = `Exact beta.3 lifecycle patch target ${basename(target)}`;
    const original = readVerifiedFile(installedHostRoot, target, label);
    assert.equal(original.bytes.byteLength, expected.byteLength, `${label} byte length drifted.`);
    assert.equal(sha256(original.bytes), expected.sha256, `${label} SHA-256 provenance drifted.`);
    let patched = decodeExactUtf8(original.bytes, label);
    let replacementCount = 0;
    if (expected.patches.includes("runtime")) {
      patched = replaceExactlyOnce(patched, BETA3_LIFECYCLE_RUNTIME_SOURCE, replacement, `${label} runtime`);
      replacementCount += 1;
    }
    if (expected.patches.includes("proof")) {
      patched = replaceExactlyOnce(
        patched,
        BETA3_COORDINATOR_ACQUIRE_SOURCE,
        BETA3_COORDINATOR_ACQUIRE_REPLACEMENT,
        `${label} coordinator proof`
      );
      replacementCount += 1;
    }
    return {
      target,
      source: original.bytes,
      identity: original.identity,
      patched: Buffer.from(patched, "utf8"),
      replacementCount,
      sha256: expected.sha256
    };
  });

  const written = [];
  try {
    for (const entry of originals) {
      written.push(entry);
      writeVerifiedFile(installedHostRoot, entry.target, entry.patched, "Gateway lifecycle patch write", entry.identity);
    }
  } catch (error) {
    const restoreErrors = [];
    for (const entry of written) {
      try {
        writeVerifiedFile(installedHostRoot, entry.target, entry.source, "Gateway lifecycle rollback", entry.identity);
      } catch (restoreError) {
        restoreErrors.push(restoreError);
      }
    }
    if (restoreErrors.length > 0) throw new AggregateError([error, ...restoreErrors], "Lifecycle patching and rollback both failed.", { cause: error });
    throw error;
  }

  let restored = false;
  return {
    records: originals.map((entry) => ({
      kind: "host-runtime-patch",
      modulePath: entry.target,
      replacementCount: entry.replacementCount,
      runtimeRoot,
      sourceSha256: entry.sha256
    })),
    restore() {
      if (restored) return;
      const restoreErrors = [];
      for (const entry of originals) {
        try {
          writeVerifiedFile(installedHostRoot, entry.target, entry.source, `Gateway lifecycle restore ${basename(entry.target)}`, entry.identity);
          const restoredSource = readVerifiedFile(installedHostRoot, entry.target, `Gateway lifecycle restored source ${basename(entry.target)}`, entry.identity);
          assert.equal(restoredSource.bytes.equals(entry.source), true, `Failed to restore exact bytes for ${basename(entry.target)}.`);
        } catch (error) {
          restoreErrors.push(error);
        }
      }
      if (restoreErrors.length > 0) throw new AggregateError(restoreErrors, "Failed to restore every beta.3 lifecycle patch target.");
      restored = true;
    }
  };
}

export function assertGatewayIsolationAudit(records, {
  workspace,
  hostRoot,
  lifecycleRuntime,
  provenance = BETA3_LIFECYCLE_SOURCE_PROVENANCE
}) {
  assert.equal(records.length, provenance.length, "Gateway lifecycle isolation did not patch every exact beta.3 target.");
  for (const record of records) {
    assert.equal(record.kind, "host-runtime-patch", "Gateway lifecycle audit contains an unexpected event.");
    assert.equal(resolve(record.runtimeRoot), resolve(lifecycleRuntime), "Gateway lifecycle runtime escaped isolation.");
    assertPathWithin(workspace, record.runtimeRoot, "Gateway lifecycle runtime");
    assertPathWithin(hostRoot, record.modulePath, "Gateway lifecycle patched module");
    const sourceContract = provenance.find((entry) => resolve(hostRoot, entry.relativePath) === resolve(record.modulePath));
    assert.ok(sourceContract, "Gateway lifecycle audit contains an unpinned patch target.");
    assert.equal(record.replacementCount, sourceContract.patches.length, "Gateway lifecycle patch count drifted.");
    assert.equal(record.sourceSha256, sourceContract.sha256, "Gateway lifecycle source provenance drifted in the audit.");
  }
  assert.equal(records.some((record) => basename(record.modulePath) === "worker.mjs"), true);
  assert.equal(
    records.some((record) => /^state-database-coordinator-[A-Za-z0-9_-]+\.js$/u.test(basename(record.modulePath))),
    true
  );
  assert.equal(records.some((record) => basename(record.modulePath).startsWith("node-sqlite-")), true);
}

function listLifecycleFiles(root, directory = root) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const candidate = resolve(directory, entry.name);
    const metadata = lstatSync(candidate);
    assert.equal(metadata.isSymbolicLink(), false, "Lifecycle runtime must not contain symbolic links.");
    const realCandidate = realpathSync(candidate);
    assertPathWithin(realpathSync(root), realCandidate, "Lifecycle artifact real path");
    if (metadata.isDirectory()) files.push(...listLifecycleFiles(root, realCandidate));
    else {
      assert.equal(metadata.isFile(), true, "Lifecycle runtime must contain only regular files and directories.");
      files.push(realCandidate);
    }
  }
  return files;
}

export function assertGatewayLifecycleArtifacts({ workspace, lifecycleRuntime }) {
  const runtimeRoot = assertRealDirectoryWithin(workspace, lifecycleRuntime, "Gateway lifecycle runtime");
  const candidates = listLifecycleFiles(runtimeRoot).filter((path) => {
    const relativePath = relative(runtimeRoot, path).split(sep).join("/");
    return /^openclaw-state-locks(?:-\d+)?\/gateway-lifecycle\.[A-Za-z0-9]+\.lock\.sqlite$/u.test(relativePath);
  });
  assert.equal(candidates.length, 1, "Isolated Gateway must create exactly one lifecycle coordinator inside the disposable runtime.");
  const candidate = candidates[0];
  const label = "Isolated Gateway lifecycle coordinator";
  const file = readVerifiedFile(runtimeRoot, candidate, label);
  assert.equal(file.bytes.byteLength > 0, true, `${label} must be non-empty.`);
  assert.equal(file.bytes.subarray(0, 16).equals(Buffer.from("SQLite format 3\0", "binary")), true, `${label} must have a SQLite header.`);

  let validationRoot;
  try {
    validationRoot = mkdtempSync(resolve(workspace, "lifecycle-sqlite-validation-"));
    const realValidationRoot = assertRealDirectoryWithin(workspace, validationRoot, "Lifecycle SQLite validation directory");
    const validationPath = resolve(realValidationRoot, "gateway-lifecycle-proof.sqlite");
    writeFileSync(validationPath, file.bytes, { flag: "wx", mode: 0o600 });
    const validationCopy = readVerifiedFile(realValidationRoot, validationPath, "Lifecycle SQLite validation copy");
    assert.equal(validationCopy.bytes.equals(file.bytes), true, "Lifecycle SQLite validation copy drifted from the verified artifact bytes.");

    const database = new DatabaseSync(validationCopy.realPath, { readOnly: true });
    try {
      assert.deepEqual({ ...database.prepare("PRAGMA integrity_check").get() }, { integrity_check: "ok" }, `${label} failed SQLite integrity_check.`);
      const pageCount = database.prepare("PRAGMA page_count").get()?.page_count;
      assert.equal(typeof pageCount === "number" && pageCount > 0, true, `${label} must contain SQLite pages.`);
      const schema = { ...database.prepare("SELECT type, name FROM sqlite_schema WHERE name = ?").get(BETA3_COORDINATOR_PROOF_TABLE) };
      assert.deepEqual(schema, { type: "table", name: BETA3_COORDINATOR_PROOF_TABLE }, `${label} is missing the exact host-contract proof table.`);
      assert.deepEqual(
        database.prepare(`PRAGMA table_info(${BETA3_COORDINATOR_PROOF_TABLE})`).all().map(({ name, type, notnull, pk }) => ({ name, type, notnull, pk })),
        [
          { name: "contract", type: "TEXT", notnull: 1, pk: 1 },
          { name: "host_version", type: "TEXT", notnull: 1, pk: 0 },
          { name: "purpose", type: "TEXT", notnull: 1, pk: 0 }
        ],
        `${label} proof schema drifted.`
      );
      assert.deepEqual(
        database.prepare(`SELECT contract, host_version, purpose FROM ${BETA3_COORDINATOR_PROOF_TABLE}`).all().map((row) => ({ ...row })),
        [{
          contract: BETA3_COORDINATOR_PROOF_CONTRACT,
          host_version: BETA3_HOST_VERSION,
          purpose: BETA3_COORDINATOR_PROOF_PURPOSE
        }],
        `${label} proof row drifted.`
      );
    } finally {
      database.close();
    }
    assertRegularRealFileWithin(realValidationRoot, validationPath, "Lifecycle SQLite validated copy", validationCopy.identity);
  } finally {
    try {
      const afterValidation = assertRegularRealFileWithin(runtimeRoot, candidate, label, file.identity);
      assert.equal(afterValidation.metadata.size > 0, true, `${label} became empty during validation.`);
    } finally {
      if (validationRoot) rmSync(validationRoot, { recursive: true, force: true });
    }
  }
  return candidate;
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
  const speechFields = ["profiles", "routes", "fallback"];
  assert.equal(manifest.configSchema?.required, undefined, "Speech routing must not be required for inbound-only use.");
  assert.deepEqual(manifest.configSchema?.if, { anyOf: speechFields.map((field) => ({ required: [field] })) }, "Packed speech routing condition drifted.");
  assert.deepEqual(manifest.configSchema?.then, { required: speechFields }, "Packed speech routing requirements drifted.");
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
