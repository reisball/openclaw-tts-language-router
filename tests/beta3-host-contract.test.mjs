import { readFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { describe, expect, it } from "vitest";

import {
  DOCUMENTED_CONFIG_END,
  DOCUMENTED_CONFIG_START,
  PLUGIN_ID,
  SECRET_ENV_NAMES,
  SPEECH_PROVIDER_ID,
  assertColdInspect,
  assertColdInventory,
  assertDocumentedConfig,
  assertPackedManifest,
  assertPathWithin,
  assertResolvedSecretAudit,
  assertRuntimeInspect,
  assertUnresolvedSecretAudit,
  createIsolatedEnvironment,
  disabledInboundConfig,
  extractDocumentedConfig,
  gatewaySafeConfig
} from "../scripts/lib/beta3-host-contract.mjs";

function manifest() {
  return {
    id: PLUGIN_ID,
    contracts: { speechProviders: [SPEECH_PROVIDER_ID] },
    configContracts: {
      secretInputs: {
        paths: [
          { path: "profiles.*.apiKey", expected: "string" },
          { path: "profiles.*.headers.*", expected: "string" }
        ]
      }
    },
    uiHints: {
      "profiles.*.apiKey": { sensitive: true },
      "profiles.*.headers.*": { sensitive: true }
    },
    configSchema: {
      additionalProperties: false,
      if: { anyOf: [{ required: ["profiles"] }, { required: ["routes"] }, { required: ["fallback"] }] },
      then: { required: ["profiles", "routes", "fallback"] }
    }
  };
}

function coldInventory(pluginRoot = "/isolated/state/npm/router") {
  return {
    registry: { source: "persisted", diagnostics: [] },
    diagnostics: [],
    plugins: [{
      id: PLUGIN_ID,
      enabled: true,
      status: "loaded",
      rootDir: pluginRoot,
      source: `${pluginRoot}/dist/index.js`,
      speechProviderIds: [SPEECH_PROVIDER_ID],
      contracts: { speechProviders: [SPEECH_PROVIDER_ID] }
    }]
  };
}

function coldInspect() {
  return {
    plugin: {
      id: PLUGIN_ID,
      packageName: PLUGIN_ID,
      imported: false,
      status: "loaded",
      rootDir: "/isolated/state/npm/router",
      speechProviderIds: [SPEECH_PROVIDER_ID],
      contracts: { speechProviders: [SPEECH_PROVIDER_ID] }
    },
    diagnostics: [],
    compatibility: [],
    install: {
      artifactKind: "npm-pack",
      artifactFormat: "tgz",
      sourcePath: "/isolated/artifacts/router.tgz",
      installPath: "/isolated/state/npm/router"
    }
  };
}

function runtimeInspect(hookEnabled) {
  return {
    plugin: {
      id: PLUGIN_ID,
      imported: true,
      status: "loaded",
      speechProviderIds: [SPEECH_PROVIDER_ID],
      hookCount: hookEnabled ? 1 : 0
    },
    capabilities: [{ kind: "speech", ids: [SPEECH_PROVIDER_ID] }],
    typedHooks: hookEnabled ? [{ name: "before_prompt_build" }] : [],
    diagnostics: [],
    compatibility: []
  };
}

function resolvedAudit() {
  return {
    status: "clean",
    resolution: { refsChecked: 2, skippedExecRefs: 0, resolvabilityComplete: true },
    summary: { plaintextCount: 0, unresolvedRefCount: 0 },
    findings: []
  };
}

describe("exact beta.3 host-contract smoke assertions", () => {
  it("derives the tested openclaw.json from the configuration reference fence", async () => {
    const reference = await readFile(join(process.cwd(), "docs", "configuration.md"), "utf8");
    const config = extractDocumentedConfig(reference);

    expect(() => assertDocumentedConfig(config)).not.toThrow();
    expect(config.tts.provider).toBe(SPEECH_PROVIDER_ID);
    expect(config.plugins.entries[PLUGIN_ID].config.profiles.multilingual.apiKey.id).toBe(SECRET_ENV_NAMES[0]);
  });

  it("fails closed when the documented fixture is missing, duplicated, or not strict JSON", () => {
    expect(() => extractDocumentedConfig("no fixture")).toThrow(/missing/);
    expect(() => extractDocumentedConfig(`${DOCUMENTED_CONFIG_START}\n\`\`\`json\n{}\n\`\`\`\n${DOCUMENTED_CONFIG_START}\n${DOCUMENTED_CONFIG_END}`)).toThrow(/duplicate/);
    expect(() => extractDocumentedConfig(`${DOCUMENTED_CONFIG_START}\n\`\`\`json5\n{}\n\`\`\`\n${DOCUMENTED_CONFIG_END}`)).toThrow(/strict JSON/);
  });

  it("derives disabled-hook and network-disabled Gateway variants without mutating the documentation", async () => {
    const config = extractDocumentedConfig(await readFile(join(process.cwd(), "docs", "configuration.md"), "utf8"));
    const disabled = disabledInboundConfig(config);
    const gateway = gatewaySafeConfig(config, "/isolated/logs/gateway.log");

    expect(disabled.plugins.entries[PLUGIN_ID].config.inboundLanguage).toEqual({ enabled: false });
    expect(config.plugins.entries[PLUGIN_ID].config.inboundLanguage.enabled).toBe(true);
    expect(gateway.discovery).toEqual({ mdns: { mode: "off" } });
    expect(gateway).toMatchObject({
      models: { catalogRefresh: { enabled: false } },
      update: { checkOnStart: false, auto: { enabled: false } },
      logging: { file: "/isolated/logs/gateway.log" }
    });
  });

  it("constructs host state solely below the fresh directory and inherits no user OpenClaw state", () => {
    const { environment, paths } = createIsolatedEnvironment({
      workspace: "/isolated/smoke",
      baseEnvironment: {
        PATH: "/usr/bin",
        HOME: "/real/home",
        OPENCLAW_STATE_DIR: "/real/state",
        OPENCLAW_CONFIG_PATH: "/real/config.json",
        OPENCLAW_GATEWAY_TOKEN: "real-token",
        NODE_OPTIONS: "--require=/real/hook.js"
      }
    });

    expect(environment.HOME).toBe(paths.home);
    expect(environment.OPENCLAW_STATE_DIR).toBe(paths.state);
    expect(environment.OPENCLAW_CONFIG_PATH).toBe(paths.config);
    expect(environment).not.toHaveProperty("OPENCLAW_GATEWAY_TOKEN");
    expect(environment).not.toHaveProperty("NODE_OPTIONS");
    for (const path of Object.values(paths)) expect(path.startsWith("/isolated/smoke/")).toBe(true);
    expect(() => assertPathWithin("/isolated/smoke", "/real/state", "state")).toThrow(/inside/);
  });

  it("detects packed manifest provider, schema, sensitivity, and SecretRef contract drift", () => {
    expect(() => assertPackedManifest(manifest())).not.toThrow();
    const providerDrift = manifest();
    providerDrift.contracts.speechProviders = ["wrong-provider"];
    expect(() => assertPackedManifest(providerDrift)).toThrow(/speech-provider/);
    const secretDrift = manifest();
    secretDrift.configContracts.secretInputs.paths.pop();
    expect(() => assertPackedManifest(secretDrift)).toThrow(/SecretRef/);
    const schemaDrift = manifest();
    delete schemaDrift.configSchema.if;
    expect(() => assertPackedManifest(schemaDrift)).toThrow(/speech routing condition/);
    const requiredDrift = manifest();
    requiredDrift.configSchema.required = ["profiles", "routes", "fallback"];
    expect(() => assertPackedManifest(requiredDrift)).toThrow(/inbound-only/);
    const partialDrift = manifest();
    partialDrift.configSchema.then.required.pop();
    expect(() => assertPackedManifest(partialDrift)).toThrow(/speech routing requirements/);
  });

  it("requires persisted cold discovery from the managed packed artifact", () => {
    expect(() => assertColdInventory(coldInventory(), "/isolated/state/npm/router")).not.toThrow();
    const derived = coldInventory();
    derived.registry.source = "derived";
    expect(() => assertColdInventory(derived, "/isolated/state/npm/router")).toThrow(/persisted/);
    const missingProvider = coldInventory();
    missingProvider.plugins[0].speechProviderIds = [];
    expect(() => assertColdInventory(missingProvider, "/isolated/state/npm/router")).toThrow();
    expect(() => assertColdInventory(coldInventory("/repository/source"), "/isolated/state/npm/router")).toThrow(/managed packed artifact/);
  });

  it("requires cold inspection to remain import-free and retain npm-pack provenance", () => {
    expect(() => assertColdInspect(coldInspect(), {
      expectedPluginRoot: "/isolated/state/npm/router",
      expectedArtifact: "/isolated/artifacts/router.tgz"
    })).not.toThrow();
    const imported = coldInspect();
    imported.plugin.imported = true;
    expect(() => assertColdInspect(imported, {
      expectedPluginRoot: "/isolated/state/npm/router",
      expectedArtifact: "/isolated/artifacts/router.tgz"
    })).toThrow(/unexpectedly imported/);
    const sourceInstall = coldInspect();
    sourceInstall.install.artifactKind = "directory";
    expect(() => assertColdInspect(sourceInstall, {
      expectedPluginRoot: "/isolated/state/npm/router",
      expectedArtifact: "/isolated/artifacts/router.tgz"
    })).toThrow();
  });

  it("requires speech registration in both modes and the hook only when enabled", () => {
    expect(() => assertRuntimeInspect(runtimeInspect(true), true)).not.toThrow();
    expect(() => assertRuntimeInspect(runtimeInspect(false), false)).not.toThrow();
    expect(() => assertRuntimeInspect(runtimeInspect(false), true)).toThrow();
    const missingProvider = runtimeInspect(true);
    missingProvider.plugin.speechProviderIds = [];
    expect(() => assertRuntimeInspect(missingProvider, true)).toThrow();
  });

  it("requires exactly two discovered refs, successful resolution, and the realistic unresolved failure", () => {
    expect(() => assertResolvedSecretAudit(resolvedAudit())).not.toThrow();
    const missingContract = resolvedAudit();
    missingContract.resolution.refsChecked = 1;
    expect(() => assertResolvedSecretAudit(missingContract)).toThrow();

    const unresolved = {
      status: "unresolved",
      resolution: { refsChecked: 2, skippedExecRefs: 0, resolvabilityComplete: true },
      summary: { plaintextCount: 0, unresolvedRefCount: 2 },
      findings: [{ code: "REF_UNRESOLVED" }, { code: "REF_UNRESOLVED" }]
    };
    expect(() => assertUnresolvedSecretAudit(unresolved)).not.toThrow();
    unresolved.summary.unresolvedRefCount = 1;
    expect(() => assertUnresolvedSecretAudit(unresolved)).toThrow();
  });
});
