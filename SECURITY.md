# Security Policy

## Supported versions

This project is at `0.1.0` and has a single supported line: the latest released
version on the `main` branch. Fixes are delivered as new releases rather than
backports.

The plugin supports OpenClaw from `2026.8.1-beta.3`. The latest verified
version is `2026.9.1-beta.1`. Reports against other hosts are still welcome,
but may be closed as out of scope.

## Reporting a vulnerability

Please report privately, not through a public issue:

1. Preferred: open a private advisory through GitHub Security Advisories at
   <https://github.com/reisball/openclaw-tts-language-router/security/advisories/new>.
2. If that is unavailable to you, open a public issue that contains **only** a
   request for a private contact channel, with no technical detail.

Please include the plugin version, the OpenClaw host version, a minimal
configuration with all secrets and hostnames redacted, and the steps needed to
reproduce. Expect an acknowledgement within a few days; this is a
volunteer-maintained project, so timelines are best effort. Please allow a
reasonable period for a fix before public disclosure.

**Never include real credentials, API keys, endpoint URLs, private hostnames, or
message content in a report.** Redact them; a placeholder is enough.

## What is in scope

This plugin's own attack surface, in particular:

- Leakage of configured credentials, headers, or endpoint URLs into logs, error
  messages, or synthesis requests.
- Leakage of user prompt text or assistant reply text into logs or into the
  fixed inbound-language instruction.
- Routing a reply to a backend other than the one its detected language selects,
  or any silent cross-language fallback after a backend failure.
- Anything reachable through the `opusenc` transcoding path: argument or path
  injection, shell invocation, temporary-file races or leftovers, unbounded
  buffering, or hangs that outlive the request deadline.
- Bypassing the documented backend response bounds: an oversize, empty, or
  non-audio response being accepted, a response buffered without limit, or a
  failed response body left undrained and uncanceled.
- Escaping the declared public SDK boundary, or the inbound-language allowlist
  applying to an agent that is not listed.
- Configuration parsing that accepts input the manifest schema is meant to
  reject.
- Weakness in the backend endpoint and redirect policy: accepting a relative
  URL, non-http(s) scheme, or URL-embedded credential, following a backend
  HTTP redirect to another origin, or forwarding configured credentials or
  headers to any origin other than the declared endpoint.

## What is out of scope

- Vulnerabilities in OpenClaw itself — report those to the OpenClaw project.
- Vulnerabilities in a configured TTS backend, or in the `opus-tools` system
  package, unless this plugin uses them unsafely.
- Consequences of a deliberately unsafe configuration, such as pointing a
  profile `endpoint` at an untrusted host or storing a credential in
  world-readable configuration.
- Missing hardening that has no demonstrable impact.

## Operator notes

- CI exercises the packed artifact on exact `openclaw@2026.8.1-beta.3` with a
  fresh home, state, config, cache, temp, and log tree. Only synthetic SecretRef
  values are materialized; the loopback-only startup probe disables update and
  hosted-catalog network work and makes no synthesis request. The gate cannot
  inherit or contact an operator's Gateway state.
- This package is not published on npm. During a controlled maintenance flow
  that updates the OpenClaw core or channel (including a host move from
  2026.8.x to 2026.9.x), do not let the host depend on a registry lookup for
  `openclaw-tts-language-router@0.1.0`; it does not exist in any registry.
  Reinstall the reviewed npm-pack artifact explicitly with `npm-pack:` and
  `--force` after rebuilding it from the reviewed source.
- Backend credentials live in profile configuration. Keep the OpenClaw
  configuration file readable only by the account running the gateway, and
  prefer structured OpenClaw SecretRefs over plaintext so credential values do
  not sit in `openclaw.json` at all:

  ```json5
  {
    profiles: {
      multilingual: {
        kind: "openai-compatible",
        endpoint: "https://tts.example.invalid/v1/audio/speech",
        apiKey: { source: "env", provider: "default", id: "TTS_API_KEY" },
        headers: {
          "x-tenant": { source: "store", provider: "default", id: "TTS_TENANT_HEADER" }
        },
        model: "multilingual-tts-v1",
        voice: "narrator"
      }
    }
  }
  ```

  The plugin (in the upcoming release; not part of v0.1.0) declares
  `profiles.*.apiKey` and `profiles.*.headers.*` under
  `configContracts.secretInputs` in its manifest. A host that supports
  manifest plugin secret inputs owns their materialization at gateway
  startup/reload and hands the plugin plain strings; the plugin performs no
  SecretRef resolution itself and is never handed an unresolved ref, so
  whether an unresolved or malformed ref blocks startup or degrades a
  surfaced owner is a host configuration/materialization decision owned by
  OpenClaw — not a plugin diagnostic. The plugin's own fail-closed validation
  applies only to credential values that actually reach the plugin runtime,
  such as blank or non-string values in a plain-literal configuration or in
  non-materialized invocation paths: those are rejected without sending a
  synthesis request, and the plugin error names only the configuration path,
  never the credential value. Neither the host degradation warnings nor
  plugin errors expose resolved or unresolved ref contents. The
  authoritative SecretRef contract is documented in the OpenClaw source
  repository (see the plugin README for the exact files).
- Backend audio responses are bounded and validated on every synthesis
  surface: empty bodies, `text/*` and JSON content types (including duplicate
  or comma-combined `Content-Type` values), and responses over 16 MiB —
  buffered, telephony, or streamed — fail closed with the sanitized provider
  error, and the backend response body is cancelled within the remaining
  deadline, never drained into logs or errors and never able to delay a
  failure past that deadline.
- `debug: true` logs routing metadata only, but that metadata still reveals
  which language and profile handled a turn. Leave it off in production unless
  you are actively diagnosing routing.
- Enabling `inboundLanguage` requires the OpenClaw `allowConversationAccess` and
  prompt-injection hook permissions. Grant them only for the agents you list in
  `agentIds`, and only if you want that behavior.
- Voice-note transcoding executes the configured `opusencPath` directly, never
  through a shell. Point it at a trusted binary — an absolute path is safest on
  a shared host.
- Endpoint and redirect policy: each profile `endpoint` must be an operator-
  declared, absolute, direct `http://` or `https://` URL — the plugin connects
  to exactly that origin. Direct HTTP is intended only for trusted loopback/LAN
  transports. Backend HTTP redirects are rejected by default and never
  followed — same-origin or cross-origin, any 3xx status — so configured
  credentials and headers are sent only to the declared endpoint, a redirect
  target is never resolved, and a redirect response becomes a sanitized
  provider error. Relative URLs, non-http(s) schemes, and URL-embedded
  credentials are rejected fail-closed by both cold manifest validation and
  runtime validation.
