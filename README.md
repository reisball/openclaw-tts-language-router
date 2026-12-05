# OpenClaw TTS Language Router

Use different voices or speech backends for different languages in OpenClaw.
The plugin detects the language of the final reply and sends it to your
configured OpenAI-compatible speech endpoint.

[Release notes](CHANGELOG.md) · [Setup](docs/setup.md) · [Plugin Configuration](docs/configuration.md)

## Features

- **Per-language voices and backends.** Route German, English, Spanish, and
  Chinese replies to different voices or endpoints.
- **Local language detection.** Short, ambiguous, or unsupported text uses your
  configured fallback.
- **Optional reply-language guidance.** Let selected agents follow the language
  of incoming messages or transcripts.
- **Optional Telegram voice notes.** Convert backend WAV audio to Ogg/Opus for
  native voice notes.

## Getting started

You need a [supported OpenClaw host](#supported-versions), npm 10 or later,
and a trusted OpenAI-compatible `/audio/speech` backend.

Follow [Setup](docs/setup.md) to build and install the plugin, configure routing,
and try a reply in German and English. To add credentials, voices, or backends,
see [Plugin Configuration](docs/configuration.md).

### Supported versions

| OpenClaw stable | Node.js required by the host |
| --- | --- |
| `2026.12.2`, `2026.12.1`, `2026.11.13` | `>=24.16.0 <25` or `>=26.1.0` |

The packed installer, configuration, and runtime registration are tested on
Node 24 for each version above. See the [full compatibility matrix](docs/compatibility.md)
for prereleases, older hosts, and the difference between declared support and
test coverage.

## Build from source

The plugin is not published to npm or ClawHub. Use the
[tarball build and install steps](docs/setup.md#1-build-and-install) to install
the current source, not the older `v0.1.0` tag. For updates, troubleshooting,
and uninstalling, see [Maintenance](docs/maintenance.md).

## Contributing

See the [contribution guidelines](CONTRIBUTING.md) and
[security reporting policy](SECURITY.md).

## License

[MIT](LICENSE).
