# Maintenance

## Update

Check the [supported OpenClaw versions](../README.md#supported-versions) before
updating the host. This package has no npm or ClawHub release. Update the source
checkout to the revision you want, then repeat the [build and install
steps](../README.md#1-build-and-install) with the newly built tarball. Do not rely
on a registry lookup for a locally built artifact. Restart the Gateway if it
has not restarted, and repeat [runtime verification](../README.md#3-verify-and-try-it).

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
