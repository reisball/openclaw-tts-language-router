# Changelog

## 0.2.0

- Chinese now uses ELD, too. Replace existing `zh-CN` or `zh-TW` routes with a single `zh` route before upgrading.
- Install from ClawHub or [build from source](https://github.com/reisball/openclaw-tts-language-router/blob/main/docs/setup.md#1-build-and-install).
- Supports OpenClaw 2026.11.13 and newer (stable).
- Use OpenClaw SecretRefs for backend API keys and headers.
- Backend requests no longer follow redirects, so credentials stay with the configured endpoint.

## [0.1.0] - 2026-08-26

- Route German, English, Spanish, and Chinese replies to different voices or speech backends, with a fallback for other or unclear languages.
- Optionally match the reply language to the incoming message or voice transcript.
- Convert WAV to Ogg/Opus for native Telegram voice notes when needed.
- Tested with OpenClaw 2026.8.1-beta.3.

[0.1.0]: https://github.com/reisball/openclaw-tts-language-router/releases/tag/v0.1.0
