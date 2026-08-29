import { describe, expect, it } from "vitest";

import { parseRouterConfig } from "../src/config.js";

function config(profile: Record<string, unknown> = {}): Record<string, unknown> {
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

describe("backend endpoint policy", () => {
  it.each([
    ["https://speech.example.test/v1/audio/speech"],
    ["http://127.0.0.1:8000/v1/audio/speech"],
    ["http://[::1]:8000/v1/audio/speech"],
    ["http://localhost:8000/v1/audio/speech"],
    ["http://192.168.1.10:8000/v1/audio/speech"],
    ["HTTP://Speech.Example.test:8080/v1/audio/speech"],
    ["https://speech.example.test/v1/audio/speech?format=mp3"]
  ])("accepts a trusted absolute direct http(s) endpoint %#", (endpoint) => {
    expect(parseRouterConfig(config({ endpoint })).profiles.local!.endpoint).toBe(endpoint);
  });

  it.each([
    ["/v1/audio/speech"],
    ["v1/audio/speech"],
    ["speech.example.test/v1/audio/speech"],
    ["//speech.example.test/v1/audio/speech"],
    ["/"],
    ["./audio/speech"],
    ["../audio/speech"]
  ])("rejects a relative endpoint URL %#", (endpoint) => {
    expect(() => parseRouterConfig(config({ endpoint }))).toThrow("profiles.local.endpoint must be an absolute http(s) URL.");
  });

  it.each([
    ["ftp://speech.example.test/v1/audio/speech"],
    ["file:///etc/passwd"],
    ["data:text/plain,hello"],
    ["javascript:alert(1)"],
    ["ws://speech.example.test/v1"],
    ["wss://speech.example.test/v1"],
    ["mailto:admin@example.test"],
    ["gopher://speech.example.test/v1"],
    ["about:blank"],
    ["blob:https://speech.example.test/uuid"],
    ["https:/speech.example.test/v1"],
    ["https:speech.example.test/v1"]
  ])("rejects a non-http(s) scheme %#", (endpoint) => {
    expect(() => parseRouterConfig(config({ endpoint }))).toThrow("profiles.local.endpoint must be an absolute http(s) URL.");
  });

  it.each([
    ["https://user:pass@speech.example.test/v1/audio/speech"],
    ["https://secret@speech.example.test/v1/audio/speech"],
    ["http://key@127.0.0.1:8000/v1/audio/speech"]
  ])("rejects URL-embedded credentials %#", (endpoint) => {
    // The raw authority check fires first (an @ in the authority), so the
    // surfaced diagnostic is the generic absolute-URL message; the value
    // itself never appears in it.
    expect(() => parseRouterConfig(config({ endpoint }))).toThrow("profiles.local.endpoint must be an absolute http(s) URL.");
    expect(() => parseRouterConfig(config({ endpoint }))).not.toThrow(/user|pass|secret|key/);
  });

  it.each([
    // Empty userinfo: the URL parser drops the segment on normalization, so
    // the raw-value authority check must catch it before parsing.
    ["https://@speech.example.test/v1/audio/speech"],
    ["http://@127.0.0.1:8000/v1/audio/speech"],
    // Literal ASCII tabs and spaces, anywhere in the value: the URL parser
    // strips tabs and can collapse spaces, erasing the evidence.
    ["https://sp\tech.example.test/v1/audio/speech"],
    ["https://speech.example.test/v1/audio\tspeech"],
    ["https://speech.example.test/v1 audio/speech"],
    ["https://speech.example.test/v1/audio/speech "],
    [" https://speech.example.test/v1/audio/speech"]
  ])("rejects empty userinfo and whitespace smuggled into the raw endpoint value %#", (endpoint) => {
    expect(() => parseRouterConfig(config({ endpoint }))).toThrow("profiles.local.endpoint must be an absolute http(s) URL.");
  });

  it.each([
    [undefined],
    [""],
    ["   "],
    [123],
    [null],
    [{}]
  ])("rejects a missing or non-string endpoint %#", (endpoint) => {
    expect(() => parseRouterConfig(config({ endpoint }))).toThrow("profiles.local.endpoint must be a non-empty string.");
  });

  it("endpoint diagnostics are value-blind: identical path-only messages across schemes", () => {
    const messages = ["/v1/audio/speech", "ftp://speech.example.test/v1", "data:text/plain,hello"].map((endpoint) => {
      try {
        parseRouterConfig(config({ endpoint }));
      } catch (error) {
        return (error as Error).message;
      }
      return "";
    });
    expect(messages.every((message) => message === "profiles.local.endpoint must be an absolute http(s) URL.")).toBe(true);
  });
});

describe("voice-note transcode configuration", () => {
  it("is opt-in and supplies conservative opusenc defaults", () => {
    expect(parseRouterConfig(config()).profiles.local!.voiceNoteTranscode).toBeUndefined();
    expect(parseRouterConfig(config({ voiceNoteResponseFormat: "wav", voiceNoteTranscode: { outputFormat: "opus" } })).profiles.local!.voiceNoteTranscode).toEqual({ outputFormat: "opus", opusencPath: "opusenc", bitrateKbps: 32 });
  });

  it.each([
    [{ voiceNoteTranscode: { outputFormat: "opus" } }, /requires voiceNoteResponseFormat/],
    [{ voiceNoteResponseFormat: "mp3", voiceNoteTranscode: { outputFormat: "opus" } }, /requires voiceNoteResponseFormat "wav"/],
    [{ voiceNoteResponseFormat: "wav", voiceNoteTranscode: { outputFormat: "wav" } }, /outputFormat must be "opus"/],
    [{ voiceNoteResponseFormat: "wav", voiceNoteTranscode: { outputFormat: "opus", bitrateKbps: 129 } }, /bitrateKbps/],
    [{ voiceNoteResponseFormat: "wav", voiceNoteTranscode: { outputFormat: "opus", opusencPath: "" } }, /opusencPath/],
    [{ voiceNoteResponseFormat: "wav", voiceNoteTranscode: { outputFormat: "opus", ffmpegPath: "/usr/bin/ffmpeg" } }, /unsupported property/]
  ])("rejects invalid contract %#", (profile, error) => {
    expect(() => parseRouterConfig(config(profile))).toThrow(error);
  });
});
