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

describe("voice-note transcode configuration", () => {
  it("is opt-in and supplies conservative FFmpeg defaults", () => {
    expect(parseRouterConfig(config()).profiles.local!.voiceNoteTranscode).toBeUndefined();
    expect(parseRouterConfig(config({ voiceNoteResponseFormat: "wav", voiceNoteTranscode: { outputFormat: "opus" } })).profiles.local!.voiceNoteTranscode).toEqual({ outputFormat: "opus", ffmpegPath: "ffmpeg", bitrateKbps: 32 });
  });

  it.each([
    [{ voiceNoteTranscode: { outputFormat: "opus" } }, /requires voiceNoteResponseFormat/],
    [{ voiceNoteResponseFormat: "wav", voiceNoteTranscode: { outputFormat: "wav" } }, /outputFormat must be "opus"/],
    [{ voiceNoteResponseFormat: "wav", voiceNoteTranscode: { outputFormat: "opus", bitrateKbps: 129 } }, /bitrateKbps/],
    [{ voiceNoteResponseFormat: "wav", voiceNoteTranscode: { outputFormat: "opus", ffmpegPath: "" } }, /ffmpegPath/]
  ])("rejects invalid contract %#", (profile, error) => {
    expect(() => parseRouterConfig(config(profile))).toThrow(error);
  });
});
