# Changelog

## Unreleased

- Add daily OpenClaw compatibility checks, documentation validation and a separate real-model CI test.

- Exclude host labels and separate captions from transcript language detection.
- Send only the configured standard `voice` field in speech requests.
- Allow slow model downloads while still timing out stalled connections.
- Correct the update guide and document optional model cleanup.

## 0.2.0

- ELD detects all supported languages, including Chinese (`zh`).
- Optional lid-lite-608 detection with a separate one-time model download.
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
