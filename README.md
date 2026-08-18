# OpenClaw TTS Language Router

`openclaw-tts-language-router` is a speech provider plugin for **OpenClaw
2026.8.1-beta.2 only**. It detects the language of the final text supplied for
synthesis locally, then uses a router-owned OpenAI-compatible HTTP backend
profile selected by language.

## API decision

This plugin does **not** delegate to arbitrary registered OpenClaw speech
providers. In beta.2, provider registration (`api.registerSpeechProvider`) and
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
        config: {
          profiles: {
            multilingual: {
              kind: "openai-compatible",
              endpoint: "https://api.example.com/v1/audio/speech",
              apiKey: "${TTS_API_KEY}",
              model: "multilingual-tts-v1",
              voice: "narrator",
              voiceNoteResponseFormat: "opus",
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
