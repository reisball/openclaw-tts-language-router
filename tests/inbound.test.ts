import { describe, expect, it } from "vitest";

import { inboundLanguageApplies, parseInboundLanguageConfig, responseLanguageInstruction } from "../src/inbound.js";

describe("inbound-language configuration", () => {
  it("is disabled by default and requires an explicit non-empty agent allowlist when enabled", () => {
    expect(parseInboundLanguageConfig(undefined)).toEqual({ enabled: false, agentIds: [] });
    expect(() => parseInboundLanguageConfig({ inboundLanguage: { enabled: true } })).toThrow(/agentIds/);
    expect(() => parseInboundLanguageConfig({ inboundLanguage: { enabled: true, agentIds: [""] } })).toThrow(/non-empty/);
  });

  it("deduplicates configured ids and fails closed for missing identities", () => {
    const config = parseInboundLanguageConfig({ inboundLanguage: { enabled: true, agentIds: ["agent-a", "agent-a", "agent-b"] } });
    expect(config).toEqual({ enabled: true, agentIds: ["agent-a", "agent-b"] });
    expect(inboundLanguageApplies(config, "agent-a")).toBe(true);
    expect(inboundLanguageApplies(config, undefined)).toBe(false);
    expect(inboundLanguageApplies(config, "agent-c")).toBe(false);
  });

  it("builds instructions exclusively from fixed language names and codes", () => {
    expect(responseLanguageInstruction("zh")).toBe("Reply to the user's current message in Chinese (zh).");
    expect(responseLanguageInstruction("zh-TW")).toBe("Reply to the user's current message in Traditional Chinese (zh-TW).");
  });
});
