# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- OpenClaw 2026.9.x support. The development SDK dependency is pinned to
  `openclaw@2026.9.1-beta.1`, and the package is built and tested against that
  SDK's public plugin surface (`plugin-sdk/plugin-entry`, `plugin-sdk/core`,
  `SpeechProviderPlugin`, `registerSpeechProvider`, and the
  `before_prompt_build` agent hook, which are structurally identical to the
  already-supported 2026.8.1-beta.2 contract). `peerDependencies.openclaw`,
  `openclaw.compat.pluginApi`, and the documented host range now cover
  `>=2026.8.1-beta.2 <2026.10.0` for the host check, with the npm peer range
  expressed as the exact union admitting the tested 2026.8.1 line (run against
  beta.2/beta.3 hosts) and the tested 2026.9.1-beta.1 SDK. No
  source changes were required by the 2026.9 SDK.
- Regression coverage for 2026.9 compatibility: the public-boundary suite now
  pins the exact dev SDK version in the lockfile and asserts the public
  entrypoints resolve from it, and the plugin integration suite asserts the
  2026.9.1-beta.1 package exports and declarations match the contract this
  plugin compiles against.

### Fixed

- `peerDependencies.openclaw` now declares
  `>=2026.8.1-beta.2 <2026.9.0 || 2026.9.1-beta.1`. Under standard npm SemVer
  prerelease rules, `2026.9.1-beta.1` cannot satisfy a plain range whose
  comparators sit on other version tuples, so the previous
  `>=2026.8.1-beta.2 <2026.10.0` made a fresh consumer install of the packed
  plugin next to `openclaw@2026.9.1-beta.1` fail with `ERESOLVE`. The union
  admits exactly the supported `2026.8.1-beta.2`/`beta.3` line and the tested
  `2026.9.1-beta.1`, and excludes `2026.10.0` and later. The host-facing
  `openclaw.compat.pluginApi` stays `>=2026.8.1-beta.2 <2026.10.0`, which
  OpenClaw's own prerelease-normalizing compatibility check evaluates as
  admitting both supported lines while excluding `2026.10.0` and later. A new
  `peer:install:smoke` gate installs the packed artifact in a fresh consumer
  project next to the exact `openclaw@2026.9.1-beta.1` peer with standard npm
  resolution — no `--legacy-peer-deps`, `--force`, or omitted peers — and the
  public-boundary suite now asserts the npm SemVer truth table of the peer
  range and that the lockfile root peer metadata equals `package.json`'s.

### Upgrade notes

- This package is not published on npm. When an OpenClaw core/channel update
  changes the host version (including a move from 2026.8.x to 2026.9.x), the
  maintenance flow must not depend on a registry lookup for
  `openclaw-tts-language-router@0.1.0` — no registry entry exists. Rebuild the
  reviewed npm-pack artifact from source and reinstall it explicitly with
  `npm-pack:` and `--force` during the controlled update flow.

- OpenClaw SecretRef support for backend profile credentials. The manifest
  declares `profiles.*.apiKey` and `profiles.*.headers.*` under
  `configContracts.secretInputs` (expected resolved type: string), and
  `uiHints` mark both credential surfaces as sensitive. An OpenClaw host that
  supports manifest plugin secret inputs owns materialization at gateway
  startup/reload; unresolved or malformed refs are host configuration/
  materialization failures, never plugin diagnostics.

### Changed

- Every backend audio response is now bounded and validated through one shared
  path before it reaches OpenClaw. Buffered, telephony, and streamed synthesis
  reject empty bodies and `text/*`/JSON content types — including duplicate or
  comma-combined `Content-Type` values where any member is text or JSON — cap
  a response at 16 MiB whether declared by `content-length` or discovered
  while reading, keep the request's end-to-end deadline (re-checked after
  every read settles), and cancel the backend response body on every failure,
  including non-2xx responses, within the remaining deadline. Streamed output
  enforces the same bound, deadline, and empty-body rules while it flows,
  validates every chunk, and its `release` callback now cancels the backend
  body even while a host reader holds the stream. All such failures surface
  the existing sanitized provider error with no cross-language retry.
- The cold config schema accepts either a plaintext string or a structured
  SecretRef object (`{source, provider, id}`) for profile API keys and header
  values, while surrounding object schemas stay strict.
- Runtime parsing is fail-closed for credential values that reach the plugin
  runtime: the plugin accepts only non-empty resolved strings, rejects blank
  or non-string credential values (for example in plain-literal or
  non-materialized invocation paths) without sending backend requests, and
  its diagnostics name only the configuration path, never the credential
  value. The plugin never sees or logs unresolved SecretRef objects; the
  host owns that degradation surface. README and SECURITY documentation now
  show real structured SecretRef examples instead of a vague
  environment-reference note.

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

[Unreleased]: https://github.com/reisball/openclaw-tts-language-router/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/reisball/openclaw-tts-language-router/releases/tag/v0.1.0
