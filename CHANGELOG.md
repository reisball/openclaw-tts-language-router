# Changelog

## 0.2.0

- Install from ClawHub or [build from source](https://github.com/reisball/openclaw-tts-language-router/blob/main/docs/setup.md#1-build-and-install).
- Supports OpenClaw 2026.11.13 and newer (stable).
- Use OpenClaw SecretRefs for backend API keys and headers.
- Backend requests no longer follow redirects, so credentials stay with the configured endpoint.

## [0.1.0] - 2026-08-26

First public release. The plugin has been exercised against an OpenClaw
`2026.8.1-beta.3` host; the package is built and tested against the
`2026.8.1-beta.2` plugin SDK and declares `>=2026.8.1-beta.2 <2026.9.0`.

### Added

- `tts-language-router` speech provider that detects the language of the actual
  final assistant reply and routes synthesis to a per-language backend route.
- Named `openai-compatible` backend profiles holding the full `/audio/speech`
  endpoint, credential, defaults, and declared streaming/telephony support, so
  routes reference a profile instead of repeating connection settings.
- Required `de`, `en`, `es`, `zh` routes plus a required global `fallback`, with
  optional `zh-CN` and `zh-TW` routes that fall back to the base `zh` route.
- Bounded, deterministic, fully local detection: Markdown, URLs, punctuation,
  emoji, and fenced code are excluded from classification while the original
  text is synthesized unchanged. Kana (including Kana with Kanji) is treated as
  unsupported Japanese rather than Chinese, and short, mixed, or low-confidence
  text selects `fallback`.
- Opt-in inbound response-language guidance for an explicit `agentIds`
  allowlist, appending one turn-scoped system context through the public
  `before_prompt_build` hook. Disabled by default and fail-closed when the agent
  identity is missing or the host blocks the hook.
- Opt-in buffered `opusenc` transcoding of WAV backend audio to native Telegram
  Ogg/Opus voice notes, with fixed argv, no shell, a process-owned temporary
  directory, and size and timeout caps.
- Canonical dotted file extensions (`.mp3`, `.opus`, `.wav`, `.aac`, `.flac`,
  `.pcm`, `.ulaw`) alongside the format identifier, so OpenClaw persistence
  writes valid filenames.
- Fail-closed error handling: backend, streaming, telephony, and transcoding
  failures surface a sanitized error with no cross-language fallback retry.
  Default logs contain no reply text, credentials, endpoints, or backend error
  detail; `debug: true` adds only language, category, confidence, and profile id.
- Quality gates: lint, typecheck, Vitest suites, build, packed-artifact public
  SDK boundary verification, `npm pack` dry run, packed-install smoke test, and
  a production audit.

[0.1.0]: https://github.com/reisball/openclaw-tts-language-router/releases/tag/v0.1.0
