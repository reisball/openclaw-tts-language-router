# Maintenance

## Update

Check the [supported OpenClaw versions](../README.md#supported-versions) before
updating the host. Published packages are available on
[ClawHub](../README.md#install-from-clawhub) and in
[GitHub releases](https://github.com/reisball/openclaw-tts-language-router/releases),
not npm. Update a ClawHub installation with:

```bash
openclaw plugins update openclaw-tts-language-router
```

For a source installation, update the checkout and repeat the [build and install
steps](setup.md#1-build-and-install). Restart the Gateway if it has not restarted,
and repeat [runtime verification](setup.md#3-verify-and-try-it).

## Continuous integration

Every PR runs lint, type checks, unit tests (including real Opus conversion),
documentation checks, build/package checks, and the pinned host/peer installation
smokes. `Required checks` succeeds only if all these jobs pass.

The daily compatibility workflow checks `latest`, `extended-stable`, and `beta`,
plus the latest host on Node 26. Logs record the resolved exact version. A beta
outside the declared peer range runs as an SDK/runtime probe, not as a claim of
installation support; it does not change the supported range.

The separate weekly/manual model workflow downloads and verifies the pinned
lid-lite model and runs its real-model tests without skips. Normal PR runs skip
that one model-dependent test and do not download the model.

Run `npm run check:local` for the network-free checks, `npm run check` for the
full local gate, or `npm run model:smoke` to include the model download and tests.

## Troubleshooting

- If the plugin is not listed, check the installed artifact and host version.
  GitHub source archives do not include the compiled plugin; use the built
  tarball.
- If the plugin is installed but the speech provider is missing, check the
  allowlist, enabled setting, and configuration with `openclaw config validate`.
  Inventory alone is not proof of registration: check
  `openclaw plugins inspect openclaw-tts-language-router --runtime --json`.
- If a registered provider returns no audio, check `tts.auto`, the channel's
  support for reply audio, and the backend URL, credentials, model, and voice.
  Use a full sentence when testing a language route; ambiguous text uses the
  fallback.
- If optional inbound guidance is not working, check the agent allowlist and
  the hook permissions for your host. Expect `before_prompt_build` in the
  runtime report only when the hook is enabled.

## Uninstall

```bash
openclaw plugins uninstall openclaw-tts-language-router --dry-run
openclaw plugins uninstall openclaw-tts-language-router
```

This removes the install record, the plugin's config entry, and its managed
files. Afterwards, point `tts.provider` at another provider (or remove the
setting) so speech synthesis has a valid target.

The optional lid-lite model remains in
`<stateDir>/models/openclaw-tts-language-router/`. If you no longer need it,
remove that directory from the same OpenClaw profile used for the download.
