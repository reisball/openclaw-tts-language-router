# Configuration reference

For installation and a first reply, follow [Setup](setup.md). The plugin
connects to explicitly configured OpenAI-compatible speech endpoints; it does
not delegate to other OpenClaw speech providers.

## Language detector

ELD is the default and needs no model download. To use
[lid-lite-608](https://huggingface.co/olaverse/lid-lite-608) by Olaverse Labs
instead, run this once using the same OpenClaw profile and OS user as the Gateway:

```sh
openclaw tts-language-router download-model
```

Set `plugins.entries.openclaw-tts-language-router.config.languageDetector`
to `"lid-lite-608"` and restart the Gateway. The command downloads and verifies
the 37 MB model; language detection then runs locally without Python or network
access. Slow downloads can continue while making progress; a two-minute stall
aborts the download without replacing an existing model. If the model is missing,
the result stays unclear. To switch back, remove the setting or set it to `"eld"`.
The supported route codes do not change.

For inbound audio, both detectors use the transcript text, excluding OpenClaw's
`[Audio]` / `Transcript:` framing and any separate `User text:` caption.

## Profiles and routes

Each profile sets the complete `/audio/speech` URL and its default model and
voice. Each route names a profile and can override its model, voice, or other
non-secret request parameters. To use different backends, define more than one
profile and point each route at the desired profile.

Configure `de`, `en`, `es`, and `zh` under `routes`, plus a separate
`fallback` alongside `routes`. Chinese uses the single `zh` route.
To give French or Italian a dedicated voice or backend, add an optional `fr`
or `it` entry under `routes` using the same profile and override fields.
Detected French or Italian uses `fallback` if its route is absent.

Use the same profile in multiple routes to share an endpoint and its
credentials. A profile can opt into streaming with `streaming: true`, or
telephony by declaring the PCM or μ-law format and sample rate.

## Profile credentials

Set `apiKey` and any required custom `headers` on the profile, never on a route.
On hosts that support plugin SecretRefs, use them to keep secrets out of
`openclaw.json`. OpenClaw resolves the references before the plugin runs; the
plugin accepts materialized strings but does not resolve references itself.
See [OpenClaw secrets](https://docs.openclaw.ai/gateway/secrets) for setup.

## Complete configuration example

This example adds environment-backed secrets, a Chinese voice,
streaming, and inbound guidance to the quickstart. Replace all placeholder
values and provide the environment variables to the Gateway. On older supported
beta hosts, use `allowPromptInjection` in place of
`allowPromptModification` for the optional hook.

<!-- beta3-host-contract-config:start -->
```json
{
  "secrets": {
    "providers": {
      "default": {
        "source": "env",
        "allowlist": [
          "TTS_ROUTER_SMOKE_API_KEY",
          "TTS_ROUTER_SMOKE_TENANT"
        ]
      }
    },
    "defaults": {
      "env": "default"
    }
  },
  "plugins": {
    "allow": [
      "openclaw-tts-language-router"
    ],
    "entries": {
      "openclaw-tts-language-router": {
        "enabled": true,
        "hooks": {
          "allowConversationAccess": true,
          "allowPromptModification": true
        },
        "config": {
          "inboundLanguage": {
            "enabled": true,
            "agentIds": [
              "support-agent"
            ]
          },
          "profiles": {
            "multilingual": {
              "kind": "openai-compatible",
              "endpoint": "https://tts.example.invalid/v1/audio/speech",
              "apiKey": {
                "source": "env",
                "provider": "default",
                "id": "TTS_ROUTER_SMOKE_API_KEY"
              },
              "headers": {
                "x-tenant": {
                  "source": "env",
                  "provider": "default",
                  "id": "TTS_ROUTER_SMOKE_TENANT"
                }
              },
              "model": "multilingual-tts-v1",
              "voice": "narrator",
              "streaming": true
            }
          },
          "routes": {
            "de": {
              "profile": "multilingual",
              "voice": "de-narrator"
            },
            "en": {
              "profile": "multilingual",
              "voice": "en-narrator"
            },
            "es": {
              "profile": "multilingual",
              "voice": "es-narrator"
            },
            "zh": {
              "profile": "multilingual",
              "voice": "zh-narrator"
            }
          },
          "fallback": {
            "profile": "multilingual"
          }
        }
      }
    }
  },
  "tts": {
    "auto": "always",
    "provider": "tts-language-router"
  }
}
```
<!-- beta3-host-contract-config:end -->

## Inbound response-language guidance

This mode does not need speech routing. Keep your existing `tts` settings
and omit `profiles`, `routes`, and `fallback` from the plugin config:

```json
{
  "plugins": {
    "entries": {
      "openclaw-tts-language-router": {
        "enabled": true,
        "hooks": { "allowConversationAccess": true, "allowPromptModification": true },
        "config": {
          "inboundLanguage": { "enabled": true, "agentIds": ["main"] }
        }
      }
    }
  }
}
```

Replace `main` with the agent you want to test.

Keep this off if you only want voice routing. To enable it, set
`inboundLanguage.enabled: true`, provide a non-empty `agentIds` allowlist, and
allow conversation access and prompt modification for the plugin. Only a
matching agent receives the guidance.

The hook detects the language of the current processed prompt, including any
transcribed text OpenClaw puts there. It does not inspect attachments or use
speech-to-text language metadata. A confident detection adds a fixed instruction
for that turn (for example, ‘Reply to the user's current message in German
(de).’). It does not copy user text or remember a language across turns.
If detection does not identify a supported language, the hook adds no
instruction. French
and Italian guidance does not require the corresponding speech route. Speech
routing still uses the actual final reply, regardless of whether the agent
followed the guidance.

## Native voice notes (optional)

Voice-note delivery depends on the channel. [Matrix][matrix-voice] accepts
compatible audio such as Ogg/Opus; [WhatsApp][whatsapp-voice] converts audio
with FFmpeg when needed. The [native Fluxer plugin][fluxer-voice] expects
16-bit PCM WAV for automatic TTS, not Opus.

[matrix-voice]: https://github.com/openclaw/openclaw/blob/v2026.12.3/extensions/matrix/src/matrix/send.ts#L261-L306
[whatsapp-voice]: https://github.com/openclaw/openclaw/blob/v2026.12.3/extensions/whatsapp/src/outbound-media-contract.ts#L153-L191
[fluxer-voice]: https://github.com/reisball/fluxer-for-openclaw/blob/b13059c/docs/setup.md#sending-native-voice-messages

If the backend returns WAV and you need a native Telegram voice message,
install the system `opus-tools` package and configure the profile:

```json
{
  "voiceNoteResponseFormat": "wav",
  "voiceNoteTranscode": {
    "outputFormat": "opus",
    "bitrateKbps": 32
  }
}
```

`bitrateKbps` is optional (6–128, default 32). Use `opusencPath` only if you
need to select a different executable; the default is `opusenc`. Conversion
produces mono Ogg/Opus, has a 2 MiB output limit, and shares the synthesis
timeout. Conversion failures do not fall back to WAV. Streaming voice notes
are not supported in this mode; audio-file streaming and telephony are
unaffected.

## Detection and behavior

Detection is local and deterministic. ELD's `extrasmall` model detects
German, English, Spanish, French, Italian, and Chinese (`zh`). It ignores
Markdown noise, URLs, punctuation, emoji, and fenced code for classification.
Synthesis receives the original text. Unclear, mixed, and unsupported text
uses the configured fallback. See [Language detectors](detectors.md) for details.

Audio files request MP3 and voice notes request Opus unless the profile
specifies another format. Streaming and telephony require explicit profile
support. Empty, text/JSON, oversized (over 16 MiB), and timed-out responses
fail with a sanitized error. Backend failures do not retry on another route.
Default logs omit reply text and backend details; `debug: true` adds only
detected language/category/confidence and the selected profile ID.

## Endpoint trust

Use an absolute, trusted HTTP(S) URL. Prefer HTTPS; use plain HTTP only for
trusted local transports. The plugin rejects redirects, so configured
credentials and headers go only to the endpoint you specified.
