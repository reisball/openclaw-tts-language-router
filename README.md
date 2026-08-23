# OpenClaw TTS Language Router

`openclaw-tts-language-router` is a plugin for **OpenClaw 2026.8.x**, starting
with `2026.8.1-beta.2`, with two independent layers:

1. An optional inbound layer uses the current processed user prompt to add a
   one-turn system-context instruction for explicitly selected agents.
2. The speech provider always detects the *actual final assistant reply* and
   selects its TTS backend/voice from that text.

The second layer is enabled by selecting `tts-language-router`; the first is
disabled by default. A model that does not follow an inbound instruction still
gets a voice matching what it actually wrote.

## API decision

This plugin does **not** delegate to arbitrary registered OpenClaw speech
providers. In the 2026.8.x API, provider registration (`api.registerSpeechProvider`) and
the provider type are public contracts, but the registry lookup/delegation
helpers are private-local SDK surfaces. This package therefore has no registry
lookup, no private SDK subpath imports, and no copied internal helpers.

Each backend is an explicit `openai-compatible` profile containing the full
`/audio/speech` endpoint, its credential (if any), defaults, and declared
streaming/telephony capabilities. Routes reference profile names, so a shared
credential or endpoint is configured once rather than repeated per language.

## Configuration

Install with the normal OpenClaw plugin flow and select `tts-language-router`:

```json5
{
  plugins: {
    entries: {
      "openclaw-tts-language-router": {
        enabled: true,
        // Required by OpenClaw for an external plugin that reads the prompt
        // and appends one turn-scoped system context.
        hooks: {
          allowConversationAccess: true,
          allowPromptInjection: true
        },
        config: {
          inboundLanguage: {
            enabled: true,
            agentIds: ["support-agent"]
          },
          profiles: {
            multilingual: {
              kind: "openai-compatible",
              endpoint: "https://tts.example.invalid/v1/audio/speech",
              model: "multilingual-tts-v1",
              voice: "narrator",
              // Lemonade/OpenMOSS emits WAV. Transcode only voice-note requests
              // to native Telegram Ogg/Opus using this host's system opusenc.
              voiceNoteResponseFormat: "wav",
              voiceNoteTranscode: {
                outputFormat: "opus",
                // opusencPath: "/usr/bin/opusenc", // defaults to "opusenc"
                bitrateKbps: 32
              },
              streaming: true,
              telephony: { responseFormat: "pcm", sampleRate: 8000 }
            }
          },
          routes: {
            de: { profile: "multilingual", voice: "de-narrator" },
            en: { profile: "multilingual", voice: "en-narrator" },
            es: { profile: "multilingual", voice: "es-narrator" },
            zh: { profile: "multilingual", voice: "zh-narrator" },
            "zh-TW": { profile: "multilingual", voice: "zh-tw-narrator" }
          },
          fallback: { profile: "multilingual" }
        }
      }
    }
  },
  tts: { auto: "always", provider: "tts-language-router" }
}
```

`de`, `en`, `es`, `zh`, and `fallback` are required. `zh-CN` and `zh-TW` are
optional: a detected locale uses its explicit route when present, otherwise it
uses the required base `zh` route. Global `fallback` is reserved for ambiguous
or unsupported text.

A route contains `profile`, plus optional `model`, `voice`, and non-secret
request `overrides`. `model` and `voice` override profile defaults. A profile
can set optional headers and request overrides, declares `streaming: true` to
enable response streaming, and declares a PCM or μ-law telephony format plus
sample rate to enable telephony.

### Native Telegram voice notes (optional)

By default, voice notes retain the backend response exactly as before. To
produce a native Telegram voice message from a backend such as OpenMOSS that
returns WAV, set both `voiceNoteResponseFormat` (the backend source format) and
`voiceNoteTranscode`. The source format must be `wav`; the latter has one fixed
`outputFormat: "opus"`, an optional direct executable `opusencPath` (default
`opusenc`), and an optional `bitrateKbps` from 6 to 128 (default 32). The plugin
buffers the source in a private temporary directory and calls `opusenc` directly
with fixed argv to emit a mono Ogg/Opus speech stream without copying WAV
comments. Opus
uses a 48 kHz codec clock, but decoders determine their actual presentation rate;
the plugin makes no stronger decoded-rate promise. It reports
`outputFormat: "opus"`, `.opus`, and `voiceCompatible: true` to OpenClaw.

Ubuntu 24.04 requires the system `opus-tools` package (the approved minimal
simulation was `opus-tools` plus five codec/container libraries and zero
upgrades). The plugin adds no production dependency, does not download a
binary, and never uses a shell. Its unique process-owned temporary directory is
removed on success, failure, timeout, and cancellation. The buffered path caps
backend source audio at 16 MiB, generated audio at 2 MiB, and `opusenc`
diagnostics at 16 KiB. A missing/unexecutable `opusenc`, encoding failure,
timeout, invalid/empty media, or cap violation fails with the normal sanitized
provider error—there is no WAV fallback and no backend retry. The complete
request timeout covers backend receipt, buffering, and conversion. Streaming
voice-note synthesis is rejected while this option is enabled because a
streaming converter is not implemented; audio-file streaming and telephony
behavior are otherwise unchanged.

## Inbound response-language guidance

Set `inboundLanguage.enabled: true` only with a non-empty `agentIds` allowlist.
The public 2026.8.x hook provides `ctx.agentId`; an absent or nonmatching identity
receives no instruction. There is deliberately no instance-wide fallback scope.
With the default omitted/disabled configuration, the plugin registers only its
existing TTS provider.

For an allowed agent, `before_prompt_build` receives the current `prompt` after
OpenClaw's media processing. Text turns use that current text; audio turns use
the processed/transcribed text that OpenClaw puts in the prompt. The plugin does
not inspect attachment data or trust STT/Whisper language metadata. It detects
only that current prompt and returns the fixed, turn-scoped system instruction:

```text
Reply to the user's current message in German (de).
```

Only the selected fixed language name and code vary. User message content is
never copied into the instruction. The hook returns `appendSystemContext`, the
public 2026.8.x system/developer-equivalent, for that one model submission; it
does not write session state, queue a next-turn injection, cache prompt text,
or retain a language across turns or sessions.

External plugins must also have the OpenClaw hook permissions in the example:
`allowConversationAccess: true` and prompt mutation allowed. If the host blocks
the hook, no inbound override is added; final-reply TTS routing remains intact.

## Detection and behavior

Detection is local, bounded, and deterministic. Markdown noise, URLs,
punctuation, emoji, and fenced code are excluded from classification but the
original text is sent to synthesis unchanged.

- Kana plus Kanji is treated as unsupported Japanese, not Chinese.
- Simplified-only and Traditional-only evidence select `zh-CN` / `zh-TW`.
  Mixed evidence deterministically selects base `zh`.
- A small Han fragment inside a clearly detected German, English, or Spanish
  reply does not override the dominant Latin language.
- Short, low-confidence, mixed, and unsupported text select `fallback`.

For inbound response-language guidance, those same short, ambiguous, mixed, or
unsupported results produce **no override**. Japanese Kana (including
Kana+Kanji) is unsupported and never treated as Chinese. A single Han
character is also too short for an inbound override (two or more may be enough
Chinese evidence); output TTS routing retains its existing Han behavior. No
configured inbound fallback is provided, so uncertain input cannot silently
change a reply's language.

For audio files and voice notes, the router returns its own response bytes with
the requested target’s format metadata. It requests Opus by default for voice
notes and MP3 otherwise; profile format settings override those defaults.
`outputFormat` stays an identifier such as `opus`, while `fileExtension` is a
canonical dotted suffix such as `.opus` (likewise `.mp3`, `.wav`, `.aac`,
`.flac`, `.pcm`, and `.ulaw`) so OpenClaw persistence creates valid filenames.
Streaming and telephony fail clearly unless that profile explicitly supports
them. Backend failures are surfaced without fallback retries, preventing silent
cross-language output. Default logs contain no reply text, credentials,
profile settings, endpoint URLs, or backend error details. `debug: true` logs
only detected language/category/confidence and profile id.

## Development

```bash
npm run lint
npm run typecheck
npm test
npm run build
npm run pack:check
npm run audit:prod
npm run check
```
