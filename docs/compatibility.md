# Compatibility

This matrix applies to the source documented here, not the older `v0.1.0` tag. The Node.js column describes the requirements of each OpenClaw host.

| OpenClaw | Node.js | What is verified |
| --- | --- | --- |
| **`2026.12.3`, `2026.12.2`, and `2026.12.1` (stable)** | `>=24.16.0 <25` or `>=26.1.0` | Managed install, config validation, and runtime registration on Node 24 for each version |
| `2026.12.1-beta.4` (prerelease) | `>=24.16.0 <25` or `>=26.1.0` | Managed install, config validation, and runtime registration on Node 24 |
| **`2026.11.13` (stable)** | `>=24.16.0 <25` or `>=26.1.0` | Managed install, config validation, and runtime registration on Node 24 |
| `2026.9.1-beta.1` | `>=22.22.3 <23`, `>=24.15.0 <25`, or `>=25.9.0` | Exact npm peer install; also the build and SDK test target |
| `2026.8.1-beta.2` to `<2026.9.0` (per the npm peer range) | See the exact host's Node requirements | Host integration is verified on `2026.8.1-beta.3`, not across the whole range |

Stable OpenClaw releases from `2026.11.13` are supported. The table lists
verified versions and previously admitted legacy hosts. See
[package.json](../package.json) for the npm peer range, including legacy exceptions.
