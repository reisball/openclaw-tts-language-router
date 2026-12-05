# Contributing

Thanks for your interest in this plugin. This repository is the canonical
development source; issues and pull requests are welcome at
<https://github.com/reisball/openclaw-tts-language-router>.

## Prerequisites

- Node.js matching the `engines` range in `package.json`
  (`>=22.22.3 <23`, `>=24.15.0 <25`, or `>=25.9.0`). Use Node
  `>=24.16.0 <25` for the stable host smoke to match CI.
- npm 10 or newer.
- Optional: the system `opus-tools` package, only if you work on or manually
  exercise Telegram voice-note transcoding.

```bash
npm ci
npm run check
```

`npm run check` is the full gate and must pass before a pull request is ready.
It runs, in order: `lint`, `typecheck`, `test`, `build`, `boundary:check`,
`pack:check`, `install:smoke`, `host:beta3:smoke`, `peer:install:smoke`, and
`audit:prod`. The beta.3 gate installs the actual tarball into isolated
OpenClaw state and validates the marked
[configuration example](docs/configuration.md#complete-configuration-example)
without synthesizing speech. CI also runs `npm run host:stable:smoke` on Node 24 to
check npm peer resolution, managed install, and runtime registration on OpenClaw
2026.11.13, and `npm run host:beta4:smoke` runs the same checks against
OpenClaw 2026.12.1-beta.4. CI checks the stable releases 2026.12.1 and
2026.12.2 individually with `node scripts/verify-modern-host.mjs <version>`.
Individual scripts can be run on their own while iterating.

## Ground rules

**Stay inside the public OpenClaw plugin SDK.** Only `openclaw/plugin-sdk/core`
and `openclaw/plugin-sdk/plugin-entry` may be imported. Private-local SDK
subpaths, `openclaw/dist/*` deep imports, ambient redeclarations of SDK types,
and copied internal helpers are rejected by `scripts/verify-package-boundary.mjs`
against the real packed artifact. If you need something the public SDK does not
expose, raise an issue rather than reaching around the boundary.

**Keep behavior fail-closed.** Ambiguous, short, mixed, or unsupported text must
select the configured `fallback` for output speech and must produce *no* inbound
override. Backend failures must surface as errors, never as a silent retry
against a different language's backend.

**Never widen what is logged.** Default logs must stay free of reply text,
prompt text, credentials, headers, endpoint URLs, and backend error bodies.
`debug: true` may add only detected language, category, confidence, and profile
id. Error messages returned to the host are deliberately sanitized.

**Do not add production dependencies casually.** The package currently ships
with zero runtime dependencies and no bundled binaries. Anything that changes
that needs justification in the pull request.

**Do not commit environment-specific material.** Hostnames, IP addresses,
credentials, personal identities, local paths, and generated artifacts
(`dist/`, `*.tgz`, `coverage/`) stay out of the repository. Use
`https://tts.example.invalid/...`-style placeholders in documentation.

## Changes that need tests

Detection rules, configuration parsing, routing selection, transcoding, and the
public package boundary each have a test file under `tests/`. A behavioral
change without a corresponding test is unlikely to be merged. Transcoding tests
inject a fake `opusenc` spawn, so they do not require `opus-tools` to be
installed.

## Compatibility claims

`openclaw.compat.pluginApi`, `openclaw.build.*`, and `peerDependencies.openclaw`
are asserted in `tests/public-boundary.test.ts`. Only widen the supported range
with concrete evidence — a build and a passing host smoke or suite against the public
SDK. "It probably still works" is not evidence.

## Commits and pull requests

- Use short, imperative, Conventional-Commit-style subjects (`feat:`, `fix:`,
  `docs:`, `chore:`).
- Keep a pull request to one focused change.
- Update `CHANGELOG.md` under `## [Unreleased]` for anything user-visible.
- State in the pull request which gates you ran and on which Node version.

## Security issues

Do not open a public issue for a vulnerability. Follow [SECURITY.md](SECURITY.md).
