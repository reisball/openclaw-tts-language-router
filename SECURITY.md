# Security Policy

## Supported versions

This project is at `0.1.0` and has a single supported line: the latest released
version on the `main` branch. Fixes are delivered as new releases rather than
backports.

The plugin targets OpenClaw hosts in the range `>=2026.8.1-beta.2 <2026.9.0`.
Reports against hosts outside that range are still welcome, but may be closed as
out of scope.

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
- Escaping the declared public SDK boundary, or the inbound-language allowlist
  applying to an agent that is not listed.
- Configuration parsing that accepts input the manifest schema is meant to
  reject.

## What is out of scope

- Vulnerabilities in OpenClaw itself — report those to the OpenClaw project.
- Vulnerabilities in a configured TTS backend, or in the `opus-tools` system
  package, unless this plugin uses them unsafely.
- Consequences of a deliberately unsafe configuration, such as pointing a
  profile `endpoint` at an untrusted host or storing a credential in
  world-readable configuration.
- Missing hardening that has no demonstrable impact.

## Operator notes

- Backend credentials live in profile configuration. Keep the OpenClaw
  configuration file readable only by the account running the gateway, and
  prefer an environment-variable reference where your host supports one.
- `debug: true` logs routing metadata only, but that metadata still reveals
  which language and profile handled a turn. Leave it off in production unless
  you are actively diagnosing routing.
- Enabling `inboundLanguage` requires the OpenClaw `allowConversationAccess` and
  prompt-injection hook permissions. Grant them only for the agents you list in
  `agentIds`, and only if you want that behavior.
- Voice-note transcoding executes the configured `opusencPath` directly, never
  through a shell. Point it at a trusted binary — an absolute path is safest on
  a shared host.
