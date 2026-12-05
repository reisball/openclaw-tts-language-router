# Contributing

## Issues

Check for duplicates. Use a short, specific title and keep each issue to one topic.

| Type | Label | Include in the issue |
| --- | --- | --- |
| Bug | `bug` | Summary, plugin and OpenClaw versions, steps to reproduce, expected and actual behavior |
| Feature | `enhancement` | Problem, proposed behavior, and acceptance criteria |
| Docs | `documentation` | Page or section and what needs to change |

Report vulnerabilities privately using the [security policy](SECURITY.md).
Do not include credentials, private endpoints, or message content in reports.

## Pull requests

Keep each pull request focused and link the related issue. Use short,
imperative commit subjects (e.g. `docs: clarify routing setup`). Update tests
and docs when behavior changes, and record user-visible changes in the
[Unreleased changelog](CHANGELOG.md#unreleased). List the checks you ran and
the Node.js version you used.

Use a Node.js version from the [package engines range](package.json) and
npm 10 or later. Run these checks before opening a pull request:

```sh
npm ci
npm run check
```

This runs lint, type checking, tests, build, and the package and public-SDK
checks, including packed installs on the documented legacy hosts. It also
runs a production dependency audit. To exercise real Telegram voice-note
transcoding locally, install the system `opus-tools` package; CI installs it.

CI also checks managed installation, configuration, and runtime registration
of the packed plugin on the modern OpenClaw versions in the
[compatibility matrix](docs/compatibility.md). To run a modern host smoke
test locally, use Node `>=24.16.0 <25` (matching CI's Node line), then run:

```sh
node scripts/verify-modern-host.mjs 2026.12.2
```

## Project constraints

- Import only `openclaw/plugin-sdk/core` and `openclaw/plugin-sdk/plugin-entry`.
  Do not deep-import, redeclare, or copy private OpenClaw internals.
- Keep ambiguous or unsupported text on the configured speech fallback, with
  no inbound override. Surface backend failures without retrying on another
  route. Keep reply text, prompts, credentials, headers, endpoints, and backend
  error bodies out of logs. Debug logs are limited to routing metadata.
- Keep production dependencies and bundled binaries at zero unless the pull
  request justifies a change. Do not commit generated artifacts (`dist/`,
  `*.tgz`, `coverage/`) or environment-specific data. Use placeholder URLs
  such as `https://tts.example.invalid/` in examples.
- Verify OpenClaw compatibility changes with a build and host smoke test or
  suite using the public SDK. Update the compatibility tests and matrix with
  the versions you actually tested.

## Release checklist

- Confirm the ClawHub publisher and package name before the first release.
  Verify that the package version and changelog match the intended release.
- Start from the exact clean release commit after CI passes. Run `npm ci`
  and `npm run check`. Create a fresh tarball with `npm pack` and check its
  file list, compiled entry point, manifest, and README links.
- Extract the tarball into a temporary directory. Validate its `package/`
  directory with `clawhub package validate <extracted-package-dir>`, then
  run `clawhub package publish <tarball> --dry-run` from the release checkout.
  Review the detected name, version, publisher if specified, and GitHub source
  commit. These checks do not publish anything.
- Review findings before releasing. See the
  [ClawHub publishing guide](https://docs.openclaw.ai/clawhub/publishing)
  for publisher setup and release verification.
