# OpenClaw TTS Language Router

`openclaw-tts-language-router` is a speech provider plugin for
**OpenClaw 2026.8.1-beta.2 only**. It detects the language of the final text
given to TTS locally, then delegates synthesis to another registered OpenClaw
speech provider.

It supports German (`de`), English (`en`), Spanish (`es`), and Han Chinese
(`zh`). Simplified and Traditional Han are detected before Latin text and can
use optional `zh-CN` / `zh-TW` routes. Short, noisy, and mixed Latin replies
use `fallback`; no external service or LLM is used for detection.

## Install and configure

Install this package using OpenClaw's normal plugin-install flow, then select
the router as the global TTS provider. The example below uses only public
provider ids and environment-variable references. Target provider credentials
remain in their existing `tts.providers` entries; routes contain no secrets.

```json5
{
  plugins: {
    entries: {
      "openclaw-tts-language-router": {
        enabled: true,
        config: {
          routes: {
            de: { provider: "azure-speech", voice: "de-DE-KatjaNeural" },
            en: { provider: "openai", model: "gpt-4o-mini-tts", voice: "shimmer" },
            es: { provider: "azure-speech", voice: "es-ES-ElviraNeural" },
            zh: { provider: "azure-speech", voice: "zh-CN-XiaoxiaoNeural" },
            "zh-TW": { provider: "azure-speech", voice: "zh-TW-HsiaoChenNeural" }
          },
          fallback: { provider: "openai", model: "gpt-4o-mini-tts", voice: "alloy" }
        }
      }
    }
  },
  tts: {
    auto: "always",
    provider: "tts-language-router",
    providers: {
      openai: { apiKey: "${OPENAI_API_KEY}" },
      "azure-speech": { apiKey: "${AZURE_SPEECH_KEY}", region: "eastus" }
    }
  }
}
```

Every v1 base language route (`de`, `en`, `es`, `zh`) and `fallback` is
required. A route has this shape:

```ts
{
  provider: string;                    // another registered speech provider
  model?: string;                      // sent as the target's model override
  voice?: string;                      // sent as the target's speakerVoice override
  overrides?: Record<string, unknown>; // non-secret target-provider request options
}
```

Route `overrides` are merged with any request overrides, then the explicit
route `model` and `voice` win. This makes an operator's language choice
predictable while preserving centrally managed provider credentials.

## Behavior

The provider registers as `tts-language-router`. For each synthesis request it:

1. Removes obvious Markdown, URLs, punctuation, emoji, and fenced code from
   the detector input; the original text is always delegated unchanged.
2. Identifies Han script first. Traditional- and Simplified-specific characters
   select `zh-TW` / `zh-CN` when those routes exist; otherwise `zh` is used.
3. Uses a bounded deterministic word-score detector for German, English, and
   Spanish. Fewer than three Latin tokens, insufficient evidence, and close
   language scores are ambiguous and select `fallback`.
4. Resolves the chosen registered provider via the public speech SDK, uses its
   existing `tts.providers.<id>` configuration, and delegates unchanged target
   semantics. Audio-file and voice-note result metadata is returned verbatim.

Streaming and telephony are passed through when the selected provider exposes
`streamSynthesize` or `synthesizeTelephony`; otherwise the request fails with a
clear capability error. A selected provider failure is surfaced as a safe
delegation error and **does not** try another route or provider. This prevents
silent cross-language output and recursive/fallback loops.

Routes that point at the router itself, target a missing provider, or choose an
unconfigured provider are rejected before text is sent to that provider.

## Privacy and logs

The detector is fully local and deterministic. Default operation does not log
reply text, credentials, route settings, endpoint URLs, or errors returned by
target providers. Set `debug: true` only when needed: it emits safe metadata
only (detected language/category/confidence and selected provider id).

## Development

This repository intentionally targets only the beta contract named above.

```bash
npm run lint
npm run typecheck
npm test
npm run build
npm run pack:check
npm run audit:prod
npm run check
```

The unit suite covers supported languages and Han variants, noisy text,
ambiguous/mixed fallback, locale mapping, registry/config errors, safe target
errors, voice-note metadata, and streaming/telephony delegation.
