import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { parseRouterConfig } from "../src/config.js";
import type { FetchLike } from "../src/router.js";
import { createLanguageRouterProvider } from "../src/router.js";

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

describe("manifest SecretRef contract", () => {
  it("declares secretInputs for profile apiKey and header values with string expectation", async () => {
    const manifest = await readManifest();
    const paths = manifest.configContracts?.secretInputs?.paths ?? [];
    expect(paths).toContainEqual({ path: "profiles.*.apiKey", expected: "string" });
    expect(paths).toContainEqual({ path: "profiles.*.headers.*", expected: "string" });
    expect(paths).toHaveLength(2);
  });

  it("accepts inbound-only configuration but rejects incomplete speech routing", async () => {
    const { validateJsonSchemaValue } = await import("openclaw/plugin-sdk/json-schema-runtime");
    const manifest = await readManifest();
    const validate = (value: Record<string, unknown>) =>
      validateJsonSchemaValue({ schema: manifest.configSchema, value, cache: false }).ok;
    const inboundOnly = { inboundLanguage: { enabled: true, agentIds: ["voice-agent"] } };
    expect(validate({})).toBe(true);
    expect(validate(inboundOnly)).toBe(true);
    const speech = config({});
    expect(validate({ ...speech, ...inboundOnly })).toBe(true);
    for (const field of ["profiles", "routes", "fallback"]) {
      const partial = { ...speech };
      delete partial[field];
      expect(validate(partial), `missing ${field}`).toBe(false);
    }
  });

  it("cold schema restricts profile endpoints to absolute direct http(s) URLs", async () => {
    const manifest = await readManifest();
    const defs = manifest.configSchema.$defs as Record<string, Record<string, unknown>>;
    const endpoint = (defs.profile as { properties: Record<string, Record<string, unknown>> }).properties.endpoint;
    expect(endpoint?.type).toBe("string");
    expect(endpoint?.format).toBe("uri");
    const pattern = new RegExp(String(endpoint?.pattern));
    for (const accepted of [
      "https://speech.example.test/v1/audio/speech",
      "http://127.0.0.1:8000/v1/audio/speech",
      "http://[::1]:8000/v1/audio/speech",
      "http://localhost:8000/v1/audio/speech",
      "HTTP://Speech.Example.test:8080/v1/audio/speech"
    ]) {
      expect(pattern.test(accepted), `${accepted} must pass the cold pattern`).toBe(true);
    }
    for (const rejected of [
      "/v1/audio/speech",
      "speech.example.test/v1/audio/speech",
      "//speech.example.test/v1/audio/speech",
      "ftp://speech.example.test/v1/audio/speech",
      "file:///etc/passwd",
      "data:text/plain,hello",
      "javascript:alert(1)",
      "ws://speech.example.test/v1",
      "wss://speech.example.test/v1",
      "mailto:admin@example.test",
      "about:blank",
      "blob:https://speech.example.test/uuid",
      "https:/speech.example.test/v1",
      "https:speech.example.test/v1",
      "https://user:pass@speech.example.test/v1",
      "https://secret@speech.example.test/v1",
      "",
      "   "
    ]) {
      expect(pattern.test(rejected), `${rejected} must fail the cold pattern`).toBe(false);
    }
  });

  it("cold schema and runtime validation agree: the pinned host validator rejects malformed HTTP-looking endpoints", async () => {
    const manifest = await readManifest();
    const { validateJsonSchemaValue } = await import("openclaw/plugin-sdk/json-schema-runtime");

    for (const endpoint of [
      "https://speech.example.test/v1/audio/speech",
      "http://127.0.0.1:8000/v1/audio/speech",
      "http://[::1]:8000/v1/audio/speech",
      "http://localhost:8000/v1/audio/speech"
    ]) {
      const cold = validateJsonSchemaValue({ schema: manifest.configSchema, value: config({ endpoint }), cache: false });
      expect(cold.ok, `${endpoint} must pass cold host validation`).toBe(true);
      expect(() => parseRouterConfig(config({ endpoint })), `${endpoint} must pass runtime validation`).not.toThrow();
    }

    // Malformed HTTP-looking URLs that satisfy no single rule on their own but
    // are not valid endpoints: invalid percent encoding in the host, an
    // unterminated IPv6 literal, and an out-of-range port. Cold validation
    // must reject exactly what runtime validation rejects — never more.
    for (const endpoint of [
      "https://sp%ech.example.test/v1/audio/speech",
      "http://%41.127.0.0.1/v1/audio/speech",
      "http://[fe80::1%eth0]/v1/audio/speech",
      "http://[::1:8000/v1/audio/speech",
      "http://127.0.0.1:99999/v1/audio/speech"
    ]) {
      const cold = validateJsonSchemaValue({ schema: manifest.configSchema, value: config({ endpoint }), cache: false });
      expect(cold.ok, `${JSON.stringify(endpoint)} must fail cold host validation`).toBe(false);
      expect(() => parseRouterConfig(config({ endpoint })), `${JSON.stringify(endpoint)} must fail runtime validation`).toThrow("profiles.local.endpoint must be an absolute http(s) URL.");
    }

    // Empty userinfo and whitespace-smuggled inputs: the URL parser drops the
    // empty userinfo segment, strips ASCII tabs, and collapses spaces, so the
    // cold schema (raw-value pattern) rejects them and runtime validation must
    // reject the same raw values before normalization can erase the evidence.
    for (const endpoint of [
      "https://@speech.example.test/v1/audio/speech",
      "http://@127.0.0.1:8000/v1/audio/speech",
      "https://sp\tech.example.test/v1/audio/speech",
      "https://speech.example.test/v1/audio\tspeech",
      "https://speech.example.test/v1 audio/speech",
      "https://speech.example.test/v1/audio/speech "
    ]) {
      const cold = validateJsonSchemaValue({ schema: manifest.configSchema, value: config({ endpoint }), cache: false });
      expect(cold.ok, `${JSON.stringify(endpoint)} must fail cold host validation`).toBe(false);
      expect(() => parseRouterConfig(config({ endpoint })), `${JSON.stringify(endpoint)} must fail runtime validation`).toThrow("profiles.local.endpoint must be an absolute http(s) URL.");
    }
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
    [{ apiKey: "" }, /apiKey: unsupported credential value/],
    [{ apiKey: "   " }, /apiKey: unsupported credential value/],
    [{ apiKey: 123 }, /apiKey: unsupported credential value/],
    [{ headers: { "x-tenant": {} } }, /headers\.x-tenant: unsupported credential value/],
    [{ headers: { "x-tenant": [] } }, /headers\.x-tenant: unsupported credential value/],
    [{ headers: { "x-tenant": undefined } }, /headers\.x-tenant: missing credential value/],
    [{ headers: { "x-tenant": null } }, /headers\.x-tenant: unsupported credential value/],
    [{ headers: { "x-tenant": "" } }, /headers\.x-tenant: unsupported credential value/],
    [{ headers: { "x-tenant": "   " } }, /headers\.x-tenant: unsupported credential value/],
    [{ headers: { "x-tenant": 123 } }, /headers\.x-tenant: unsupported credential value/]
  ])("fails closed on blank or non-string credential values %#", (profile, error) => {
    expect(() => parseRouterConfig(config(profile))).toThrow(error);
  });

  it.each([
    [{ headers: { "x-tenant": undefined } }],
    [{ headers: { "x-tenant": null as unknown as string } }],
    [{ headers: { "x-tenant": "" } }]
  ])("never silently drops a configured header credential %#", (profile) => {
    expect(() => parseRouterConfig(config(profile))).toThrow(/headers\.x-tenant/);
  });

  it("accepts a genuinely omitted apiKey as the documented optional behavior", () => {
    const profile = parseRouterConfig(config({})).profiles.local!;
    expect(Object.hasOwn(profile, "apiKey")).toBe(false);
    expect(profile.apiKey).toBeUndefined();
  });

  it("rejects an explicitly configured apiKey: undefined as a present non-string credential", () => {
    expect(() => parseRouterConfig(config({ apiKey: undefined }))).toThrow("profiles.local.apiKey: unsupported credential value.");
  });

  it("synthesis fails closed before any backend request when the API key is explicitly configured as non-string", async () => {
    const fetchMock = vi.fn<FetchLike>().mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => "audio/mpeg" },
      body: null
    });

    const provider = createLanguageRouterProvider({
      fetch: fetchMock,
      debug: () => {}
    });
    const request = {
      text: "This is a clear English response and it will help you today.",
      cfg: {},
      providerConfig: config({ apiKey: undefined }),
      target: "voice-note",
      timeoutMs: 1_000
    } as never;

    await expect(provider.synthesize!(request)).rejects.toThrow(/unsupported credential value/);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(provider.isConfigured({ cfg: {}, providerConfig: config({ apiKey: undefined }) } as never)).toBe(false);
    expect(provider.isConfigured({ cfg: {}, providerConfig: config({}) } as never)).toBe(true);
  });

  it("credential diagnostics contain only the configuration path", () => {
    let message = "";
    try {
      parseRouterConfig(config({ apiKey: 42 }));
      expect.unreachable("configuration must be rejected.");
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toBe("profiles.local.apiKey: unsupported credential value.");
  });

  it("credential rejection is value-blind: identical diagnostics for any non-string object", () => {
    const messages = [ {}, { source: "env", provider: "p", id: "I" }, [], 123, null ].map((value) => {
      try {
        parseRouterConfig(config({ apiKey: value }));
      } catch (error) {
        return (error as Error).message;
      }
      return "";
    });
    expect(messages.every((message) => message === "profiles.local.apiKey: unsupported credential value.")).toBe(true);
  });
});