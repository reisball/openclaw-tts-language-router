import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseRouterConfig } from "../src/config.js";

type Manifest = {
  configContracts?: {
    secretInputs?: {
      bundledDefaultEnabled?: boolean;
      paths: Array<{ path: string; expected?: string; ownerKind?: string }>;
    };
  };
  uiHints?: Record<string, { label?: string; sensitive?: boolean }>;
  configSchema: Record<string, unknown>;
};

async function readManifest(): Promise<Manifest> {
  return JSON.parse(await readFile(join(process.cwd(), "openclaw.plugin.json"), "utf8")) as Manifest;
}

function config(profile: Record<string, unknown>): Record<string, unknown> {
  return {
    profiles: {
      local: {
        kind: "openai-compatible",
        endpoint: "https://speech.example.test/v1/audio/speech",
        model: "model",
        voice: "voice",
        ...profile
      }
    },
    routes: { de: { profile: "local" }, en: { profile: "local" }, es: { profile: "local" }, zh: { profile: "local" } },
    fallback: { profile: "local" }
  };
}

const secretRef = Object.freeze({ source: "env", provider: "default", id: "TTS_API_KEY" });

describe("manifest SecretRef contract", () => {
  it("declares secretInputs for profile apiKey and header values with string expectation", async () => {
    const manifest = await readManifest();
    const paths = manifest.configContracts?.secretInputs?.paths ?? [];
    expect(paths).toContainEqual({ path: "profiles.*.apiKey", expected: "string" });
    expect(paths).toContainEqual({ path: "profiles.*.headers.*", expected: "string" });
    expect(paths).toHaveLength(2);
  });

  it("keeps one declared owner behavior supported by the host (no invalid ownerKind)", async () => {
    const manifest = await readManifest();
    for (const entry of manifest.configContracts?.secretInputs?.paths ?? []) {
      expect(entry.ownerKind === undefined || entry.ownerKind === "route").toBe(true);
    }
  });

  it("marks profile credential paths as sensitive UI hints", async () => {
    const manifest = await readManifest();
    expect(manifest.uiHints?.["profiles.*.apiKey"]?.sensitive).toBe(true);
    expect(manifest.uiHints?.["profiles.*.headers.*"]?.sensitive).toBe(true);
  });

  it("cold schema accepts either plaintext strings or structured SecretRef objects for credentials", async () => {
    const manifest = await readManifest();
    const defs = manifest.configSchema.$defs as Record<string, Record<string, unknown>>;
    expect(defs.secretRef).toEqual({
      type: "object",
      additionalProperties: false,
      required: ["source", "provider", "id"],
      properties: {
        source: { enum: ["env", "file", "exec", "store"] },
        provider: { type: "string", minLength: 1 },
        id: { type: "string", minLength: 1 }
      }
    });
    const profile = defs.profile as { properties: Record<string, unknown> };
    expect(profile.properties.apiKey).toEqual({
      anyOf: [
        { type: "string", description: "Plaintext backend credential." },
        { $ref: "#/$defs/secretRef", description: "OpenClaw SecretRef materialized to a string by the host before the plugin runtime runs." }
      ]
    });
    expect(profile.properties.headers).toEqual({
      type: "object",
      additionalProperties: { $ref: "#/$defs/secretInputValue" }
    });
  });
});

describe("runtime handling of credentials", () => {
  it("accepts literal plaintext strings and empty credential fields", () => {
    expect(parseRouterConfig(config({ apiKey: "sk-literal" })).profiles.local!.apiKey).toBe("sk-literal");
    expect(parseRouterConfig(config({})).profiles.local!.apiKey).toBeUndefined();
    expect(parseRouterConfig(config({ headers: { "x-tenant": "tenant-value" } })).profiles.local!.headers).toEqual({ "x-tenant": "tenant-value" });
  });

  it.each([
    [{ apiKey: {} }, /apiKey: unsupported credential value/],
    [{ apiKey: [] }, /apiKey: unsupported credential value/],
    [{ apiKey: { source: "carrier-pigeon", provider: "default", id: "X" } }, /apiKey: unsupported credential value/],
    [{ apiKey: { source: "env", provider: "", id: "X" } }, /apiKey: unsupported credential value/],
    [{ apiKey: { source: "env", provider: "default" } }, /apiKey: unsupported credential value/],
    [{ apiKey: "" }, /apiKey: unsupported credential value/],
    [{ headers: { "x-tenant": {} } }, /headers\.x-tenant: unsupported credential value/],
    [{ headers: { "x-tenant": [] } }, /headers\.x-tenant: unsupported credential value/],
    [{ headers: { "x-tenant": undefined } }, /headers\.x-tenant: missing credential value/],
    [{ headers: { "x-tenant": null } }, /headers\.x-tenant: unsupported credential value/],
    [{ headers: { "x-tenant": "" } }, /headers\.x-tenant: unsupported credential value/],
    [{ headers: { "x-tenant": "   " } }, /headers\.x-tenant: unsupported credential value/],
    [{ headers: { "x-tenant": 123 } }, /headers\.x-tenant: unsupported credential value/]
  ])("fails closed on malformed or non-string credential values %#", (profile, error) => {
    expect(() => parseRouterConfig(config(profile))).toThrow(error);
  });

  it.each([
    [{ headers: { "x-tenant": undefined } }],
    [{ headers: { "x-tenant": null as unknown as string } }],
    [{ headers: { "x-tenant": "" } }]
  ])("never silently drops a configured header credential %#", (profile) => {
    expect(() => parseRouterConfig(config(profile))).toThrow(/headers\.x-tenant/);
  });

  it("header failure diagnostics reveal only the config path, not secret material", () => {
    let message = "";
    try {
      parseRouterConfig(config({ headers: { "x-tenant": { source: "store", provider: "tenant-store", id: "TENANT_TOKEN" } } }));
      expect.unreachable("configuration must be rejected.");
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toBe("profiles.local.headers.x-tenant: unresolved or non-string SecretRef.");
    expect(message).not.toContain("tenant-store");
    expect(message).not.toContain("TENANT_TOKEN");
  });

  it.each([
    [{ apiKey: secretRef }, "profiles.local.apiKey"],
    [{ apiKey: { source: "file", provider: "filemain", id: "/tts/tenantHeader" } }, "profiles.local.apiKey"],
    [{ headers: { "x-tenant": { source: "store", provider: "default", id: "TENANT" } } }, "profiles.local.headers.x-tenant"]
  ])("fails closed on unresolved SecretRef objects %# without echoing their content", (profile, expectedPath) => {
    let message = "";
    try {
      parseRouterConfig(config(profile));
      expect.unreachable("parseRouterConfig must reject unresolved SecretRef objects.");
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain(expectedPath);
    expect(message).toContain("unresolved or non-string SecretRef");
  });

  it("diagnostics never echo credential object content", () => {
    const secret = { source: "env", provider: "super-secret-provider", id: "SKY_HIGH_TOKEN" };
    let message = "";
    try {
      parseRouterConfig(config({ apiKey: secret }));
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("profiles.local.apiKey");
    expect(message).not.toContain("super-secret-provider");
    expect(message).not.toContain("SKY_HIGH_TOKEN");
    expect(message).not.toBe("");
  });
});