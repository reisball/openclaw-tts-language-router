# Setup

You need a [supported OpenClaw host](compatibility.md) and a trusted
OpenAI-compatible `/audio/speech` backend. If it requires credentials, see
[profile credentials](configuration.md#profile-credentials).

### 1. Build and install

Choose [ClawHub](../README.md#install-from-clawhub) once the package is
published, or build from source as shown below. Both paths use the same
configuration in step 2.

#### Build from source

With npm 10 or newer, build and install an npm tarball. Use `main` for the current
development version, or check out the branch or tag matching this guide before
building. The older `v0.1.0` tag does not include the current host compatibility
changes.

```bash
git clone https://github.com/reisball/openclaw-tts-language-router.git
cd openclaw-tts-language-router
npm ci
npm pack
openclaw plugins install npm-pack:"$PWD/openclaw-tts-language-router-0.2.0.tgz" --force --accept-capabilities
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

Next: see [Plugin Configuration](configuration.md) for credentials and optional
features, or [Maintenance](maintenance.md) to update, troubleshoot, or uninstall.
