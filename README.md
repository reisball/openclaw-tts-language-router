# OpenClaw TTS Language Router

Use different voices or speech backends for different languages in OpenClaw.
The plugin detects the language of the final reply and sends it to your
configured OpenAI-compatible speech endpoint.

[Release notes](CHANGELOG.md) · [Setup][setup] · [Plugin Configuration][config]

## Features

- **Per-language voices and backends.** Route German, English, Spanish, and
  Chinese replies to different voices or endpoints.
- **Local language detection.** Short, ambiguous, or unsupported text uses your
  configured fallback.
- **Optional reply-language guidance.** Let selected agents follow the language
  of incoming messages or transcripts.
- **Optional [native voice notes][voice-notes].** Convert backend WAV to
  Ogg/Opus when needed.

## Getting started

You need a [supported OpenClaw host](#supported-versions) and a trusted
OpenAI-compatible `/audio/speech` backend.

### Install from ClawHub

Available once the plugin is published. Replace `<package-spec>` with the
package name shown on its ClawHub listing:

```sh
openclaw plugins install "clawhub:<package-spec>"
```

Until then, [build from source][install] (npm 10 or later).
Then follow [Setup][setup] to configure routing and try a reply in German and
English. For all settings, see [Plugin Configuration][config].

### Supported versions

| OpenClaw stable | Node.js required by the host |
| --- | --- |
| `2026.12.3`, `2026.12.2`, `2026.12.1`, `2026.11.13` | `>=24.16.0 <25` or `>=26.1.0` |

The packed installer, configuration, and runtime registration are tested on
Node 24 for each version above. See the [full compatibility matrix][compatibility]
for prereleases, older hosts, and the difference between declared support and
test coverage.

For updates, troubleshooting, and uninstalling, see [Maintenance][maintenance].

## Contributing

See the [contribution guidelines][contributing] and
[security reporting policy][security].

## License

[MIT](LICENSE).

[setup]: https://github.com/reisball/openclaw-tts-language-router/blob/main/docs/setup.md
[config]: https://github.com/reisball/openclaw-tts-language-router/blob/main/docs/configuration.md
[compatibility]: https://github.com/reisball/openclaw-tts-language-router/blob/main/docs/compatibility.md
[install]: https://github.com/reisball/openclaw-tts-language-router/blob/main/docs/setup.md#1-build-and-install
[maintenance]: https://github.com/reisball/openclaw-tts-language-router/blob/main/docs/maintenance.md
[contributing]: https://github.com/reisball/openclaw-tts-language-router/blob/main/CONTRIBUTING.md
[security]: https://github.com/reisball/openclaw-tts-language-router/blob/main/SECURITY.md
[voice-notes]: https://github.com/reisball/openclaw-tts-language-router/blob/main/docs/configuration.md#native-voice-notes-optional
