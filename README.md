# OpenClaw TTS Language Router

[![CI](https://github.com/reisball/openclaw-tts-language-router/actions/workflows/ci.yml/badge.svg)](https://github.com/reisball/openclaw-tts-language-router/actions/workflows/ci.yml)

Use different voices or speech backends for different languages in OpenClaw. The
plugin detects the language of the final reply and routes it to a configured
OpenAI-compatible speech endpoint. Unclear or unsupported text uses your fallback.

## Supported versions

This table applies to the **current source**, not the old `v0.1.0` tag.

| OpenClaw | Node.js | What is verified |
| --- | --- | --- |
| **`2026.12.2` and `2026.12.1` (stable)** | `>=24.16.0 <25` or `>=26.1.0` | Managed install, config validation, and runtime registration on Node 24 for each version |
| `2026.12.1-beta.4` (prerelease) | `>=24.16.0 <25` or `>=26.1.0` | Managed install, config validation, and runtime registration on Node 24 |
| **`2026.11.13` (stable)** | `>=24.16.0 <25` or `>=26.1.0` | Managed install, config validation, and runtime registration on Node 24 |
| `2026.9.1-beta.1` | `>=22.22.3 <23`, `>=24.15.0 <25`, or `>=25.9.0` | Exact npm peer install; also the build and SDK test target |
| `2026.8.1-beta.2` to `<2026.9.0` (per the npm peer range) | See the exact host's Node requirements | Host integration is verified on `2026.8.1-beta.3`, not across the whole range |

Other OpenClaw versions are not declared as supported npm peers. The exact
installation constraints are in [package.json](package.json).

## Quickstart

You need OpenClaw, npm 10 or newer to build the package, and a trusted
OpenAI-compatible `/audio/speech` backend. If it requires credentials, see
[profile credentials](docs/configuration.md#profile-credentials).

### 1. Build and install

The plugin is not on npm or ClawHub. Build a tarball from the GitHub source
instead of pointing OpenClaw directly at the Git repository.

```bash
git clone https://github.com/reisball/openclaw-tts-language-router.git
cd openclaw-tts-language-router
npm ci
npm pack
openclaw plugins install npm-pack:"$PWD/openclaw-tts-language-router-0.1.0.tgz" --force --accept-capabilities
```

Review the source and capabilities first. `--force` confirms the non-ClawHub
source and also permits replacement if the plugin is already installed.

### 2. Configure speech routing

Merge this example into your existing `openclaw.json`, preserving other entries
and allowlist items. Replace the example URL, model, and voices with values your
backend accepts. This example does not enable inbound language guidance.

```json
{
  "plugins": {
    "allow": ["openclaw-tts-language-router"],
    "entries": {
      "openclaw-tts-language-router": {
        "enabled": true,
        "config": {
          "profiles": {
            "speech": {
              "kind": "openai-compatible",
              "endpoint": "https://tts.example.invalid/v1/audio/speech",
              "model": "tts-model",
              "voice": "default-voice"
            }
          },
          "routes": {
            "de": { "profile": "speech", "voice": "german-voice" },
            "en": { "profile": "speech", "voice": "english-voice" },
            "es": { "profile": "speech" },
            "zh": { "profile": "speech" }
          },
          "fallback": { "profile": "speech" }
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

### 3. Verify and try it

Restart the Gateway if the installation has not already restarted it, then run:

```bash
openclaw plugins inspect openclaw-tts-language-router --runtime --json
```

Look for the registered `tts-language-router` speech provider. Ask for a
full sentence in German, then one in English. On a channel that supports reply
audio, the final replies should use your German and English voices respectively.

## Documentation

- [Configuration reference](docs/configuration.md): language routes, credentials,
  optional inbound guidance, Telegram voice notes, and routing behavior.
- [Update, uninstall, and troubleshooting](docs/maintenance.md)
- [Contributing](CONTRIBUTING.md) · [Security reporting](SECURITY.md) · [Releases](https://github.com/reisball/openclaw-tts-language-router/releases)
- [MIT license](LICENSE)
