# OpenClaw TTS Language Router

[![CI](https://github.com/reisball/openclaw-tts-language-router/actions/workflows/ci.yml/badge.svg)](https://github.com/reisball/openclaw-tts-language-router/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

`openclaw-tts-language-router` supports the stable OpenClaw release `2026.11.13`
and retains its previous beta compatibility. It has two independent
layers:

1. An optional inbound layer uses the current processed user prompt to add a
   one-turn system-context instruction for explicitly selected agents.
2. The speech provider always detects the *actual final assistant reply* and
   selects its TTS backend/voice from that text.

The second layer is enabled by selecting `tts-language-router`; the first is
disabled by default. A model that does not follow an inbound instruction still
gets a voice matching what it actually wrote.

This repository is the canonical development source. The package is **not
published to ClawHub or npm yet**. Build and review an npm-pack
tarball from the GitHub source, then give that artifact to OpenClaw.

## Requirements

- **OpenClaw:** `2026.11.13` for the configuration below. That host requires Node
  `>=24.16.0 <25 || >=26.1.0`; see `package.json` for the exact plugin peer range.
- **Node.js** supported by your chosen OpenClaw version, plus npm 10 or
  newer to build and pack the artifact.
- **At least one OpenAI-compatible `/audio/speech` backend** you can reach from
  the OpenClaw host, plus its credential if it requires one.
- **Optional:** the system `opus-tools` package, only if you enable native
  Telegram voice-note transcoding (see below). The plugin ships no runtime
  dependency and downloads no binary.

## Install from GitHub source

Build from the current source for OpenClaw `2026.11.13`; the older
`v0.1.0` tag does not support this host:

```bash
git clone https://github.com/reisball/openclaw-tts-language-router.git
cd openclaw-tts-language-router
npm ci
npm run check            # full gate, including the packed-install smoke test
npm pack                 # writes openclaw-tts-language-router-<version>.tgz

openclaw plugins install npm-pack:"$PWD/openclaw-tts-language-router-0.1.0.tgz" --force --accept-capabilities
```

`npm-pack:` uses the same managed npm project path as a registry install, so it
is the closest local equivalent to a published package. `--force` confirms the
reviewed non-ClawHub source and permits replacing an existing installation.
Review the plugin before accepting its capabilities with `--accept-capabilities`.

Do not give OpenClaw the Git repository or a GitHub-generated source archive:
neither contains `dist/`, and OpenClaw installs git sources with lifecycle
scripts disabled and development dependencies omitted. This repository keeps a
`prepare` script so `npm pack` builds the compiled files before assembling the
tarball; compiled output is not committed.

## Enable and configure

A newly installed plugin that still needs configuration stays disabled. Add the
configuration below to your OpenClaw config, then enable the plugin:

```bash
openclaw plugins enable openclaw-tts-language-router
```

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
            },
            "zh-TW": {
              "profile": "multilingual",
              "voice": "zh-tw-narrator"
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

The `hooks` permissions are required because this example enables the optional
inbound layer. On older supported beta hosts, use
`allowPromptInjection` instead of `allowPromptModification`. Replace the two
placeholder environment variable names and the
`.invalid` endpoint with your own SecretRef provider inputs and trusted backend.
The example is strict JSON so it can be used directly as `openclaw.json`.

The `hooks` permissions are only needed for the optional inbound layer. Omit
`inboundLanguage` and those permissions if you want speech routing alone.

`de`, `en`, `es`, `zh`, and `fallback` are required. `zh-CN` and `zh-TW` are
optional: a detected locale uses its explicit route when present, otherwise it
uses the required base `zh` route. Global `fallback` is reserved for ambiguous
or unsupported text.

A route contains `profile`, plus optional `model`, `voice`, and non-secret
request `overrides`. `model` and `voice` override profile defaults. A profile
can set optional headers and request overrides, declares `streaming: true` to
enable response streaming, and declares a PCM or μ-law telephony format plus
sample rate to enable telephony.

Keep credentials in the profile, not in routes.

### SecretRefs for profile credentials (Unreleased)

Planned for the next release — not part of the published v0.1.0 package;
build from a source checkout containing this change to use it. Once released,
`profiles.<id>.apiKey` and every value in `profiles.<id>.headers` will accept
either a plaintext string or a structured OpenClaw SecretRef:

```json5
{
  source: "env" | "file" | "exec" | "store",
  provider: "default", // matches your secrets.providers entry
  id: "...",           // env: "TTS_API_KEY"; file: "/tts/tenantHeader"; etc.
}
```

The manifest (from this unreleased change) declares these paths under
`configContracts.secretInputs`, and an OpenClaw host that supports manifest
plugin secret inputs owns their materialization: at gateway startup/reload the
host resolves each declared ref and substitutes a plain materialized string
into the config before the plugin runtime runs. The plugin reads resolved
values, not ref objects, and performs no SecretRef resolution itself. Whether
an unresolved or malformed ref blocks startup or degrades a surfaced owner is
a host configuration/materialization decision owned by OpenClaw, not a plugin
diagnostic: the plugin is never handed an unresolved ref and never sees or
logs ref objects. Separately, the plugin's own fail-closed validation applies
to credential values that actually reach the plugin runtime — for example a
blank or non-string value in a plain-literal configuration, in raw
`providerConfig`-style invocation, or from any host path that delivers values
without materialization: such values are rejected, never silently dropped,
and the plugin error names only the configuration path, never the credential
value. A plaintext string remains a valid input, but a SecretRef keeps the
value out of `openclaw.json` and reduces its local exposure. The
authoritative description of the SecretRef contract (`{source, provider, id}`
per-source id grammars, `secrets.providers` setup, and host-side
materialization and degradation behavior) lives in the OpenClaw source
repository at `docs/gateway/secrets.md` ("SecretRef contract", "Runtime
model") and `docs/plugins/manifest.md` ("configContracts reference"),
matching the `openclaw` package version this plugin is built against; no
stable public web anchor is cited here to avoid documenting host behavior
that a future host release may change.

## Verify

Installing or removing plugin code needs a Gateway restart; a managed Gateway
with config reload restarts itself.

```bash
openclaw gateway restart                # only if your Gateway is unmanaged
openclaw plugins list --json | jq '.plugins[] | select(.id == "openclaw-tts-language-router")'
openclaw plugins inspect openclaw-tts-language-router --runtime --json
```

`plugins list` is a cold inventory check. `inspect --runtime` is the one that
proves the running module registered its surfaces: expect the
`tts-language-router` speech provider, and — only when `inboundLanguage.enabled`
is `true` — a `before_prompt_build` hook. Then send a message in a language you
routed and confirm the reply audio uses that language's voice.

## Update

This package is **not published on npm**. When your OpenClaw core or channel
update changes the host version (for example a host moving from 2026.8.x to
2026.9.x), the update flow must not rely on a registry lookup for
`openclaw-tts-language-router@0.1.0`: no such registry entry exists, so
`plugins update` from a registry source cannot serve it. For a later
GitHub-source version, check out its reviewed tag, repeat the build, checks, and
`npm pack` steps above, then reinstall the newly named tarball with `npm-pack:`
and `--force` as part of the controlled maintenance flow. Restart the Gateway
if it is unmanaged and repeat the runtime verification. The generic
`plugins update` command is not the update path for this locally built
artifact flow.

## Uninstall

```bash
openclaw plugins uninstall openclaw-tts-language-router --dry-run
openclaw plugins uninstall openclaw-tts-language-router
```

This removes the install record, the plugin's config entry, and its managed
files. Afterwards, point `tts.provider` at another provider (or remove the
setting) so speech synthesis has a valid target.

## API decision

This plugin does **not** delegate to arbitrary registered OpenClaw speech
providers. In the 2026.8.x and 2026.9.x APIs, provider registration
(`api.registerSpeechProvider`) and
the provider type are public contracts, but the registry lookup/delegation
helpers are private-local SDK surfaces. This package therefore has no registry
lookup, no private SDK subpath imports, and no copied internal helpers.

Each backend is an explicit `openai-compatible` profile containing the full
`/audio/speech` endpoint, its credential (if any), defaults, and declared
streaming/telephony capabilities. Routes reference profile names, so a shared
credential or endpoint is configured once rather than repeated per language.

### Endpoint trust model

Operators must configure a **trusted, direct HTTP(S) speech endpoint** per
profile — the plugin connects to exactly that URL and nothing else:

- `endpoint` must be an absolute `http://` or `https://` URL. Relative URLs and
  every other scheme (`ftp:`, `file:`, `data:`, `ws:`, `mailto:`, ...) are
  rejected fail-closed by both the cold config schema and runtime validation,
  before any synthesis request is sent.
- Direct `http://` is intentionally supported for **trusted loopback/LAN
  transports** (for example a local TTS server on `127.0.0.1` or a LAN host).
  There is no HTTPS-only requirement because plaintext HTTP to a trusted local
  network is a deliberate deployment choice; do not point `http://` at anything
  you do not fully trust.
- **Backend redirects are always rejected, never followed** — same-origin or
  cross-origin, `301`/`302`/`303`/`307`/`308` alike. A redirect response fails
  synthesis with the normal sanitized provider error; the `Location` target is
  never resolved or exposed.
- Because no redirect is ever followed, the profile's configured credentials
  (`apiKey`) and custom `headers` are sent **only to the declared endpoint** —
  never to any redirected origin.

## Native Telegram voice notes (optional)

By default, voice notes retain the backend response exactly as before. To
produce a native Telegram voice message from a backend that returns WAV, set
both `voiceNoteResponseFormat` (the backend source format) and
`voiceNoteTranscode`. The source format must be `wav`; the latter has one fixed
`outputFormat: "opus"`, an optional direct executable `opusencPath` (default
`opusenc`), and an optional `bitrateKbps` from 6 to 128 (default 32). The plugin
buffers the source in a private temporary directory and calls `opusenc` directly
with fixed argv to emit a mono Ogg/Opus speech stream without copying WAV
comments. Opus
uses a 48 kHz codec clock, but decoders determine their actual presentation rate;
the plugin makes no stronger decoded-rate promise. It reports
`outputFormat: "opus"`, `.opus`, and `voiceCompatible: true` to OpenClaw.

This path requires the host's system `opus-tools` package (on Ubuntu 24.04,
`opus-tools` plus its codec/container libraries). The plugin adds no production
dependency, does not download a binary, and never uses a shell. Its unique
process-owned temporary directory is removed on success, failure, timeout, and
cancellation. Every backend audio response is capped at 16 MiB (see Detection
and behavior); this path additionally caps generated audio at 2 MiB and
`opusenc` diagnostics at 16 KiB. A missing/unexecutable
`opusenc`, encoding failure, timeout, invalid/empty media, or cap violation
fails with the normal sanitized provider error—there is no WAV fallback and no
backend retry. The complete request timeout covers backend receipt, buffering,
and conversion. Streaming voice-note synthesis is rejected while this option is
enabled because a streaming converter is not implemented; audio-file streaming
and telephony behavior are otherwise unchanged.

## Inbound response-language guidance

Set `inboundLanguage.enabled: true` only with a non-empty `agentIds` allowlist.
The public 2026.8.x/2026.9.x hook provides `ctx.agentId`; an absent or nonmatching identity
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
public 2026.8.x/2026.9.x system/developer-equivalent, for that one model submission; it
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
cross-language output. Backend HTTP redirects (same-origin or cross-origin)
are rejected rather than followed: synthesis fails with the sanitized provider
error, the `Location` target is never resolved or exposed, and no second
request is made to any origin. Default logs contain no reply text, credentials,
profile settings, endpoint URLs, or backend error details. `debug: true` logs
only detected language/category/confidence and profile id.

Every backend audio response is bounded and validated before it reaches
OpenClaw. Buffered and telephony synthesis read the response incrementally
under the request's end-to-end deadline — re-checked after every read settles
— and reject empty bodies, `text/*` and JSON content types (including
duplicate or comma-combined `Content-Type` values where any member is text or
JSON), and responses over 16 MiB, whether declared through `content-length`
or discovered while reading. Non-2xx responses and every read failure cancel
the backend response body within the remaining deadline, and a body whose
cancellation never settles cannot delay the sanitized failure past that
deadline. Streamed output applies the same content-type, empty-body, 16 MiB,
and deadline rules while the stream flows, fails the stream instead of
overrunning them, validates every chunk, and cancels the backend body when
the stream fails or the host cancels or releases it — even while a host
reader holds the stream. Oversize, empty, or non-audio responses fail with
the normal sanitized provider error and no cross-language retry; audio,
binary, and undeclared content types remain accepted because audio media
types cannot be enumerated exhaustively.

## Development

```bash
npm ci
npm run check
```

`npm run check` is the full gate. The individual steps are:

```bash
npm run lint            # eslint
npm run typecheck       # tsc --noEmit
npm test                # vitest
npm run build           # tsc -p tsconfig.build.json
npm run boundary:check  # public OpenClaw SDK boundary, against the packed artifact
npm run pack:check      # npm pack --dry-run
npm run install:smoke   # install the packed tarball and verify its contents
npm run host:beta3:smoke  # exact beta.3 manifest/config/SecretRef host contract
npm run host:stable:smoke  # managed install and runtime on OpenClaw 2026.11.13 (Node 24.16+)
npm run peer:install:smoke  # fresh install with exact openclaw@2026.9.1-beta.1 peer, no ERESOLVE
npm run audit:prod      # npm audit --omit=dev --audit-level=high
```

The package and host smoke commands operate on a real `npm pack` artifact in a
temporary
directory. The beta.3 host-contract smoke additionally installs the tarball
through exact `openclaw@2026.8.1-beta.3`, validates the marked `openclaw.json`
example with the legacy hook permission, requires persisted cold discovery,
resolves only two synthetic
SecretRefs, starts a loopback-only Gateway with every state/config/cache/temp/log
path isolated and all update/catalog network work disabled, and checks runtime
speech-provider plus enabled/disabled hook registration. It never synthesizes
speech. Because beta.3 hard-codes its lifecycle coordinator under `/tmp`, the
smoke fail-closed validates pinned names, sizes, and SHA-256 digests for the exact
installed-host bundles, rejects realpath or file-identity escapes, and temporarily
routes both coordinator implementations to its isolated runtime. The real Gateway
also writes a synthetic proof row through its coordinator path; the smoke requires
that contained regular file to be a non-empty, valid SQLite database with the exact
proof schema and data, then restores every host bundle byte-for-byte. The separate
peer smoke remains pinned to exact `openclaw@2026.9.1-beta.1` with standard npm
resolution. Registry-dependent
smokes skip with a clear message only when every reported diagnostic is a
recognized transient registry-availability failure.
Transcoding tests
inject a fake `opusenc`, so `opus-tools` is not needed to run the suite; one
integration test self-skips without it. CI installs `opus-tools` and runs the
same `npm run check` on every supported Node line. It publishes nothing.
On Node 24, CI also runs `npm run host:stable:smoke` to validate the packed
plugin with the current stable OpenClaw installer and inspect runtime registration.

See [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request, and
[SECURITY.md](SECURITY.md) for how to report a vulnerability privately.
Released changes are listed in [CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE)
