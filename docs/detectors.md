# Language detectors

## Built-in detector

The default uses the `eld/extrasmall` model from [Efficient Language Detector
(ELD)](https://github.com/nitotm/efficient-language-detector-js) by Nito T.M.
(Apache-2.0) for all supported languages. Classification is local. The plugin
accepts reliable detections for German, English, Spanish, French, Italian,
and Chinese (`zh`). Unclear or conflicting results use the fallback voice
and do not add inbound language guidance. The speech endpoint still receives
the original text for synthesis.

## Optional lid-lite-608 detector

See [configuration](configuration.md#language-detector) for the one-time
download and selector. The adapter runs the original fastText coverage model
locally using Node WebAssembly and maps supported labels to the same route
codes as ELD. This is whole-text classification, not word-level detection.

## Inject a detector in source or tests

Implement the [`LanguageDetector`](../src/detect.ts) interface:
`detect(text, context)` returns a `DetectionResult` with an optional supported
`language`, a `confidence` value, and a `category`, synchronously or in a promise. Omit `language` when there
is not enough evidence. The router uses the language (not the confidence)
to choose a configured route. The context distinguishes speech routing
(`"reply"`) from inbound prompt guidance (`"inbound"`).

Pass the implementation as `detector` in the dependencies of
[`createLanguageRouterProvider`](../src/router.ts). For example, a test can
inject a detector that always reports an ambiguous result and verify that
the fallback route is used:

```ts
const provider = createLanguageRouterProvider({
  fetch: (input, init) => fetch(input, init),
  detector: {
    detect: () => ({ confidence: 0, category: "ambiguous" }),
  },
});
```

This changes provider-side classification only. To change inbound guidance
as well, wire the detector into the `before_prompt_build` hook in
[`src/index.ts`](../src/index.ts) and retain the existing checks for selected
agents and fixed instruction text. This is an internal source and test seam,
not a public API for third-party detectors.

## Future option: OpenClaw Decision Model

A Decision Model adapter is not shipped. An implementation would need an
async detection path: await [`api.runtime.decisions.evaluate`][decision]
on a host that supports it, from a live operation with a trusted owning agent
and its cancellation signal. For speech routing, verify the host and provider
request expose the needed context before attempting an adapter; do not infer
agent identity from the text. Keep the local detector as the default.

Send only the needed text as evidence and ask a typed `choice` question with
supported language codes and an explicit `unclear` option. Use `zh` for Chinese.
Treat `unclear`, an invalid or weak result, and model unavailability
or timeout as no confident classification; normal speech fallback and no
inbound guidance are preferable to guessing. Propagate cancellation instead
of starting more work. Start with a local provider and compare wrong-voice
selections, fallback rates, and latency against ELD on the same fixtures,
including short, mixed-language, and transcribed input. A hosted provider
would receive the text supplied for classification and could incur charges;
make that data flow explicit and require opt-in before enabling it.

[decision]: https://docs.openclaw.ai/concepts/decision-models#call-from-a-plugin
