# Language detectors

## Built-in detector

The default uses the `eld/extrasmall` model from [Efficient Language Detector
(ELD)](https://github.com/nitotm/efficient-language-detector-js) by Nito T.M.
(Apache-2.0) for Latin-script text. Classification runs locally; it does not
send text to a model provider. The plugin accepts reliable Latin-script
detections for German, English, Spanish, French, and Italian. The configured
speech endpoint still receives the original text for synthesis. Short Latin
fragments or messages with conflicting language evidence use the fallback
voice and do not add inbound language guidance.

The plugin's script rules handle Han separately from ELD: evidence specific
to one writing system selects `zh-CN` or `zh-TW`; shared or mixed evidence
selects `zh`. Kana prevents a Japanese passage from being routed as Chinese,
and a small Han fragment does not override a clear Latin-script detection.
The reply detector can route a single Han character; inbound guidance requires
at least two when classifying text as Chinese. See the [configuration
reference](configuration.md#profiles-and-routes) for route fallback behavior.

## Inject a detector in source or tests

Implement the synchronous [`LanguageDetector`](../src/detect.ts) interface:
`detect(text, context)` returns a `DetectionResult` with an optional supported
`language`, a `confidence` value, and a `category`. Omit `language` when there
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
not a public detector API or a setting in `openclaw.json`.

## Future option: OpenClaw Decision Model

A Decision Model adapter is not shipped. An implementation would need an
async detection path: await [`api.runtime.decisions.evaluate`][decision]
on a host that supports it, from a live operation with a trusted owning agent
and its cancellation signal. For speech routing, verify the host and provider
request expose the needed context before attempting an adapter; do not infer
agent identity from the text. Keep the local detector as the default.

Send only the needed text as evidence and ask a typed `choice` question with
supported language codes and an explicit `unclear` option. Preserve the local
Han and Kana rules rather than asking the model to infer Chinese script
variants. Treat `unclear`, an invalid or weak result, and model unavailability
or timeout as no confident classification; normal speech fallback and no
inbound guidance are preferable to guessing. Propagate cancellation instead
of starting more work. Start with a local provider and compare wrong-voice
selections, fallback rates, and latency against ELD on the same fixtures,
including short, mixed-language, and transcribed input. A hosted provider
would receive the text supplied for classification and could incur charges;
make that data flow explicit and require opt-in before enabling it.

[decision]: https://docs.openclaw.ai/concepts/decision-models#call-from-a-plugin
