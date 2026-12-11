# OpenClaw TTS Language Router

Use different voices or speech backends for different languages in OpenClaw.
The plugin detects the language of the final reply and sends it to your
configured OpenAI-compatible speech endpoint.

[Release notes](CHANGELOG.md) · [Setup][setup] · [Plugin Configuration][config]

## Features

- **Per-language voices and backends.** Route German, English, Spanish, and
  Chinese replies to different voices or endpoints; optionally add French and
  Italian voices.
- **Local language detection.** Runs on your machine for all supported
  languages, including Chinese (`zh`). If no supported language is identified,
  speech uses your configured fallback.
- **Optional reply-language guidance.** Let selected agents follow the language
  of incoming messages or transcripts.
- **Optional [native voice notes][voice-notes].** Convert backend WAV to
  Ogg/Opus when needed.

## Getting started

You need a [supported OpenClaw host](#supported-versions) and a trusted
OpenAI-compatible `/audio/speech` backend for speech routing only.
[Inbound language guidance][inbound] works with your existing TTS provider.

### Install from ClawHub

```sh
openclaw plugins install clawhub:openclaw-tts-language-router
```

Alternatively, [build from source][install] (npm 10 or later).
Then follow [Setup][setup] to configure routing and try a reply in German and
English. For all settings, see [Plugin Configuration][config].

### Supported versions

- **Supported:** OpenClaw `2026.11.13` or newer (stable).
- **Tested on:** `2026.11.13`, `2026.12.1`, `2026.12.2`, and `2026.12.3` (Node 24).

- **Prereleases:** When a prerelease line is enabled, later previews of that same version are admitted up to stable. This is not a claim that each build was tested. The `2026.12.6` line is admitted from `beta.1`; the packed-plugin smoke test targets `2026.12.6-beta.1`.

Use a Node.js version supported by your OpenClaw host.

For updates, troubleshooting, and uninstalling, see [Maintenance][maintenance].

## Contributing

See the [contribution guidelines][contributing] and the [detector guide][detectors].

## Acknowledgments

- [Efficient Language Detector (ELD)][eld] is the default and needs no model
  download. Thanks to Nito T.M. and the ELD contributors.
- [lid-lite-608][lid-lite] is an optional detector with a one-time model
  download. Thanks to Olaverse Labs. See [how to enable it][lid-lite-setup].

## License

[MIT](LICENSE).

[setup]: https://github.com/reisball/openclaw-tts-language-router/blob/main/docs/setup.md
[config]: https://github.com/reisball/openclaw-tts-language-router/blob/main/docs/configuration.md
[install]: https://github.com/reisball/openclaw-tts-language-router/blob/main/docs/setup.md#1-build-and-install
[maintenance]: https://github.com/reisball/openclaw-tts-language-router/blob/main/docs/maintenance.md
[contributing]: https://github.com/reisball/openclaw-tts-language-router/blob/main/CONTRIBUTING.md
[voice-notes]: https://github.com/reisball/openclaw-tts-language-router/blob/main/docs/configuration.md#native-voice-notes-optional
[eld]: https://github.com/nitotm/efficient-language-detector-js
[detectors]: https://github.com/reisball/openclaw-tts-language-router/blob/main/docs/detectors.md

[inbound]: https://github.com/reisball/openclaw-tts-language-router/blob/main/docs/configuration.md#inbound-response-language-guidance

[lid-lite]: https://huggingface.co/olaverse/lid-lite-608
[lid-lite-setup]: https://github.com/reisball/openclaw-tts-language-router/blob/main/docs/configuration.md#language-detector
