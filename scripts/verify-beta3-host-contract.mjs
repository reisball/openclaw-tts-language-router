import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { clearTimeout, setTimeout } from "node:timers";
import { fileURLToPath } from "node:url";

import {
  BETA3_HOST_VERSION,
  PLUGIN_ID,
  SECRET_SENTINELS,
  assertColdInspect,
  assertColdInventory,
  assertDocumentedConfig,
  assertPackedManifest,
  assertResolvedSecretAudit,
  assertRuntimeInspect,
  assertUnresolvedSecretAudit,
  createIsolatedEnvironment,
  disabledInboundConfig,
  extractDocumentedConfig,
  gatewaySafeConfig
} from "./lib/beta3-host-contract.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const workspace = mkdtempSync(join(tmpdir(), "openclaw-tts-router-beta3-host-"));
const { environment: isolatedEnvironment, paths } = createIsolatedEnvironment({ workspace });
const { environment: materializedEnvironment } = createIsolatedEnvironment({
  workspace,
  materializeSecrets: true
});
const consumer = join(workspace, "consumer");
const artifacts = join(workspace, "artifacts");

function sanitizeOutput(value) {
  let sanitized = String(value ?? "");
  for (const sentinel of Object.values(SECRET_SENTINELS)) sanitized = sanitized.replaceAll(sentinel, "<synthetic-sentinel>");
  sanitized = sanitized.replaceAll(workspace, "<isolated-smoke>");
  return sanitized.slice(-4000).trim();
}

function run(command, args, { cwd = consumer, env = isolatedEnvironment, expectedStatus = 0, timeout = 120_000 } = {}) {
  const result = spawnSync(command, args, {
    cwd,
    env,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
    timeout
  });
  if (result.error) throw result.error;
  if (result.status !== expectedStatus) {
    const output = sanitizeOutput(`${result.stdout}\n${result.stderr}`);
    throw new Error(`${command} ${args.join(" ")} exited ${result.status}; expected ${expectedStatus}.${output ? `\n${output}` : ""}`);
  }
  return result.stdout;
}

function runOpenClaw(cli, args, options = {}) {
  return run(process.execPath, [cli, ...args], options);
}

function parseJson(raw, label) {
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new Error(`${label} did not return JSON.`, { cause: error });
  }
}

const HARD_REGISTRY_FAILURE_PATTERNS = [
  /\bE40[134]\b/u,
  /\b(?:401 Unauthorized|403 Forbidden|404 Not Found)\b/iu,
  /\b(?:ENEEDAUTH|EAUTH[A-Z_]*|EOTP|ERR_INVALID_AUTH)\b/u,
  /\b(?:unable to authenticate|authentication (?:failed|required)|authorization (?:failed|required))\b/iu,
  /\b(?:ETARGET|ENOVERSIONS)\b/u,
  /\b(?:no matching version found|no match found for version|package or version not found)\b/iu,
  /\b(?:ECONFIG|ERR_INVALID_ARG(?:_[A-Z]+)?|ERR_INVALID_URL)\b/u,
  /\b(?:invalid|malformed|unknown|unsupported)\s+(?:npm\s+)?config(?:uration)?\b/iu
];

const TRANSIENT_REGISTRY_ERROR_CODES = new Set([
  "EAI_AGAIN",
  "ENOTFOUND",
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "E500",
  "E502",
  "E503",
  "E504"
]);
const TRANSIENT_REGISTRY_HTTP_PATTERN =
  /\b(?:500 Internal Server Error|502 Bad Gateway|503 Service Unavailable|504 Gateway Timeout)\b/iu;

function isTransientRegistryFailure(output) {
  if (HARD_REGISTRY_FAILURE_PATTERNS.some((pattern) => pattern.test(output))) return false;
  const errorCodes = [...output.matchAll(/\bnpm (?:error|ERR!) code ([A-Z][A-Z0-9_]*)\b/giu)]
    .map((match) => match[1].toUpperCase());
  if (errorCodes.length > 0) {
    return errorCodes.every((code) => TRANSIENT_REGISTRY_ERROR_CODES.has(code));
  }
  return TRANSIENT_REGISTRY_HTTP_PATTERN.test(output);
}

async function reserveLoopbackPort() {
  return await new Promise((resolvePort, reject) => {
    const server = createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : undefined;
      server.close((error) => {
        if (error) reject(error);
        else if (port === undefined) reject(new Error("Failed to reserve an isolated loopback port."));
        else resolvePort(port);
      });
    });
  });
}

async function verifyGatewayMaterialization(cli, documentedConfig) {
  mkdirSync(dirname(paths.logFile), { recursive: true, mode: 0o700 });
  writeFileSync(paths.config, `${JSON.stringify(gatewaySafeConfig(documentedConfig, paths.logFile), null, 2)}\n`, { mode: 0o600 });
  const port = await reserveLoopbackPort();
  await new Promise((resolveReady, reject) => {
    const child = spawn(process.execPath, [
      cli,
      "gateway",
      "run",
      "--allow-unconfigured",
      "--bind",
      "loopback",
      "--auth",
      "none",
      "--port",
      String(port),
      "--ws-log",
      "compact"
    ], {
      cwd: consumer,
      env: materializedEnvironment,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let output = "";
    let settled = false;
    let ready = false;
    let failure;
    let forceKillTimeout;
    const timeout = setTimeout(() => stop(new Error("Isolated beta.3 Gateway did not become ready within 30 seconds.")), 30_000);

    function collect(chunk) {
      output = `${output}${String(chunk)}`.slice(-64 * 1024);
      if (!ready && output.includes("[gateway] ready")) {
        ready = true;
        stop();
      }
    }

    function stop(error) {
      failure ??= error;
      child.kill("SIGTERM");
      forceKillTimeout ??= setTimeout(() => child.kill("SIGKILL"), 5_000);
    }

    function finish(error) {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (forceKillTimeout) clearTimeout(forceKillTimeout);
      if (error) reject(error);
      else resolveReady();
    }

    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.once("error", (error) => {
      stop(error);
      finish(error);
    });
    child.once("exit", (code, signal) => {
      if (failure) {
        finish(failure);
        return;
      }
      if (!ready) {
        finish(new Error(`Isolated beta.3 Gateway exited before ready (code=${String(code)}, signal=${String(signal)}).\n${sanitizeOutput(output)}`));
        return;
      }
      if (code !== 0 && signal !== "SIGTERM") {
        finish(new Error(`Isolated beta.3 Gateway did not shut down cleanly (code=${String(code)}, signal=${String(signal)}).`));
        return;
      }
      finish();
    });
  });
  const gatewayLog = readFileSync(paths.logFile, "utf8");
  if (!gatewayLog.includes("gateway ready")) throw new Error("Isolated beta.3 Gateway log did not record readiness.");
  for (const sentinel of Object.values(SECRET_SENTINELS)) {
    if (gatewayLog.includes(sentinel)) throw new Error("Isolated beta.3 Gateway log exposed a synthetic materialized sentinel.");
  }
}

async function verifyHostContract() {
  for (const directory of [
    consumer,
    artifacts,
    paths.home,
    paths.state,
    paths.cache,
    paths.data,
    paths.temp,
    paths.npmCache,
    paths.npmPrefix
  ]) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
  }
  writeFileSync(paths.npmUserConfig, "", { mode: 0o600 });
  writeFileSync(paths.npmGlobalConfig, "", { mode: 0o600 });

  const registryProbe = spawnSync("npm", ["view", `openclaw@${BETA3_HOST_VERSION}`, "version", "--json"], {
    cwd: consumer,
    env: isolatedEnvironment,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 30_000
  });
  if (registryProbe.error) {
    throw new Error("npm registry probe could not be started or completed.", { cause: registryProbe.error });
  }
  if (registryProbe.signal !== null || !Number.isInteger(registryProbe.status)) {
    throw new Error(
      `npm registry probe did not complete normally (status=${String(registryProbe.status)}, signal=${String(registryProbe.signal)}).`
    );
  }
  if (registryProbe.status !== 0) {
    const output = `${registryProbe.stdout}\n${registryProbe.stderr}`;
    if (isTransientRegistryFailure(output)) {
      console.log(`Skipped exact OpenClaw ${BETA3_HOST_VERSION} host-contract smoke: the npm registry is not reachable.`);
      return;
    }
    const sanitized = sanitizeOutput(output);
    throw new Error(
      `npm registry probe failed with status ${String(registryProbe.status)} and was not a recognized transient registry failure.${sanitized ? `\n${sanitized}` : ""}`
    );
  }
  const probedVersion = parseJson(registryProbe.stdout, "npm registry probe");
  if (probedVersion !== BETA3_HOST_VERSION) throw new Error(`npm registry probe returned unexpected OpenClaw version: ${String(probedVersion)}`);

  const documentedConfig = extractDocumentedConfig(readFileSync(join(root, "README.md"), "utf8"));
  assertDocumentedConfig(documentedConfig);
  writeFileSync(join(consumer, "package.json"), `${JSON.stringify({
    name: "beta3-host-contract-smoke",
    version: "0.0.0",
    private: true,
    type: "module"
  }, null, 2)}\n`);

  const packed = parseJson(run("npm", ["pack", "--json", "--pack-destination", artifacts], { cwd: root }), "npm pack");
  const filename = packed[0]?.filename;
  if (typeof filename !== "string") throw new Error("npm pack did not report a package artifact.");
  const artifact = join(artifacts, filename);

  run("npm", [
    "install",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    "--no-package-lock",
    "--save-exact",
    `openclaw@${BETA3_HOST_VERSION}`
  ]);
  const hostRoot = join(consumer, "node_modules", "openclaw");
  const installedHost = JSON.parse(readFileSync(join(hostRoot, "package.json"), "utf8"));
  if (installedHost.version !== BETA3_HOST_VERSION) {
    throw new Error(`Expected exact openclaw@${BETA3_HOST_VERSION}, installed ${String(installedHost.version)}.`);
  }
  const cli = join(hostRoot, "openclaw.mjs");

  writeFileSync(paths.config, `${JSON.stringify(documentedConfig, null, 2)}\n`, { mode: 0o600 });
  runOpenClaw(cli, ["plugins", "install", `npm-pack:${artifact}`, "--force"], { env: materializedEnvironment });

  const enabledValidation = parseJson(runOpenClaw(cli, ["config", "validate", "--json"], { env: materializedEnvironment }), "enabled config validation");
  if (enabledValidation.valid !== true || enabledValidation.path !== paths.config || enabledValidation.warnings?.length !== 0) {
    throw new Error("Exact beta.3 rejected or warned on the documented openclaw.json.");
  }

  const coldInventory = parseJson(runOpenClaw(cli, ["plugins", "list", "--json"], { env: materializedEnvironment }), "cold plugin inventory");
  const coldInspect = parseJson(runOpenClaw(cli, ["plugins", "inspect", PLUGIN_ID, "--json"], { env: materializedEnvironment }), "cold plugin inspection");
  const managedPluginRoot = realpathSync(coldInspect.plugin.rootDir);
  assertColdInventory(coldInventory, managedPluginRoot);
  assertColdInspect(coldInspect, { expectedPluginRoot: managedPluginRoot, expectedArtifact: artifact });
  assertPackedManifest(JSON.parse(readFileSync(join(managedPluginRoot, "openclaw.plugin.json"), "utf8")));

  const unresolvedAudit = parseJson(runOpenClaw(cli, ["secrets", "audit", "--json"], { expectedStatus: 2 }), "unresolved SecretRef audit");
  assertUnresolvedSecretAudit(unresolvedAudit);
  const resolvedAudit = parseJson(runOpenClaw(cli, ["secrets", "audit", "--json"], { env: materializedEnvironment }), "resolved SecretRef audit");
  assertResolvedSecretAudit(resolvedAudit);

  const enabledRuntime = parseJson(runOpenClaw(cli, ["plugins", "inspect", PLUGIN_ID, "--runtime", "--json"], { env: materializedEnvironment }), "enabled runtime inspection");
  assertRuntimeInspect(enabledRuntime, true);
  await verifyGatewayMaterialization(cli, documentedConfig);

  const disabledConfig = disabledInboundConfig(documentedConfig);
  writeFileSync(paths.config, `${JSON.stringify(disabledConfig, null, 2)}\n`, { mode: 0o600 });
  const disabledValidation = parseJson(runOpenClaw(cli, ["config", "validate", "--json"], { env: materializedEnvironment }), "disabled config validation");
  if (disabledValidation.valid !== true || disabledValidation.warnings?.length !== 0) {
    throw new Error("Exact beta.3 rejected the documented config with inbound guidance disabled.");
  }
  const disabledRuntime = parseJson(runOpenClaw(cli, ["plugins", "inspect", PLUGIN_ID, "--runtime", "--json"], { env: materializedEnvironment }), "disabled runtime inspection");
  assertRuntimeInspect(disabledRuntime, false);

  console.log(`Verified ${filename} on exact openclaw@${BETA3_HOST_VERSION}: cold manifest/config discovery, two synthetic SecretRefs, isolated startup materialization, speech provider, and conditional hook registration passed.`);
}

try {
  await verifyHostContract();
} finally {
  rmSync(workspace, { recursive: true, force: true });
}
