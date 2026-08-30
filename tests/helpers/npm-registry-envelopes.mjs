const PROXY_HELP = "If you are behind a proxy, please make sure that the 'proxy' config is set properly.  See: 'npm help config'";
const PROXY_HELP_LINES = [
  "If you are behind a proxy, please make sure that the",
  "'proxy' config is set properly.  See: 'npm help config'"
];
const SUMMARY = "FetchError: request to http://127.0.0.1:9/openclaw failed, reason: connect ECONNREFUSED 127.0.0.1:9";

function canonicalEnvelope({ label, npmRoot, cacheRoot, splitProxyHelp }) {
  const proxyLines = splitProxyHelp ? PROXY_HELP_LINES : [PROXY_HELP];
  return Object.freeze({
    label,
    stdout: `${JSON.stringify({
      error: {
        code: "ECONNREFUSED",
        summary: SUMMARY,
        detail: proxyLines.join("\n")
      }
    }, null, 2)}\n`,
    stderr: [
      "npm error code ECONNREFUSED",
      "npm error syscall connect",
      "npm error errno ECONNREFUSED",
      `npm error ${SUMMARY}`,
      `npm error     at ClientRequest.<anonymous> (${npmRoot}/node_modules/minipass-fetch/lib/index.js:130:14)`,
      "npm error     at ClientRequest.emit (node:events:509:28)",
      "npm error     at emitErrorEvent (node:_http_client:109:11)",
      "npm error     at _destroy (node:_http_client:993:9)",
      "npm error     at onSocketNT (node:_http_client:1014:5)",
      "npm error     at process.processTicksAndRejections (node:internal/process/task_queues:91:21) {",
      "npm error   code: 'ECONNREFUSED',",
      "npm error   errno: 'ECONNREFUSED',",
      "npm error   syscall: 'connect',",
      "npm error   address: '127.0.0.1',",
      "npm error   port: 9,",
      "npm error   type: 'system'",
      "npm error }",
      "npm error",
      ...proxyLines.map((line) => `npm error ${line}`),
      `npm error A complete log of this run can be found in: ${cacheRoot}/_logs/2026-08-30T09_06_35_433Z-debug-0.log`,
      ""
    ].join("\n")
  });
}

export const CANONICAL_NPM_REGISTRY_ENVELOPES = Object.freeze([
  canonicalEnvelope({
    label: "npm 10.9.4 ECONNREFUSED envelope",
    npmRoot: "/isolated/npm10/node_modules/npm",
    cacheRoot: "/isolated/npm10-cache",
    splitProxyHelp: true
  }),
  canonicalEnvelope({
    label: "npm 11.16.0 ECONNREFUSED envelope",
    npmRoot: "/usr/lib/node_modules/npm",
    cacheRoot: "/isolated/npm11-cache",
    splitProxyHelp: false
  })
]);

export const MALFORMED_OR_CONFLICTING_REGISTRY_DOCUMENTS = Object.freeze([
  {
    label: "an incomplete JSON error object",
    stdout: `${JSON.stringify({ error: { code: "ETIMEDOUT" } }, null, 2)}\n`,
    stderr: ""
  },
  {
    label: "truncated JSON with a transient code",
    stdout: '{\n  "error": {\n    "code": "ETIMEDOUT"',
    stderr: ""
  },
  {
    label: "a transient HTTP code with stray JSON punctuation",
    stdout: "",
    stderr: "npm error code E503\n[\n]"
  },
  {
    label: "conflicting timeout and reset roots",
    stdout: "",
    stderr: "npm error code ETIMEDOUT\nnpm error errno ECONNRESET\nnpm error connect ECONNRESET"
  },
  {
    label: "conflicting HTTP 503 and 504 roots",
    stdout: "",
    stderr: "npm error code E503\n504 Gateway Timeout"
  },
  {
    label: "conflicting syscall and reason operations",
    stdout: "",
    stderr: "npm error code ETIMEDOUT\nnpm error syscall read\nnpm error connect ETIMEDOUT"
  },
  {
    label: "an HTTP root with an incompatible network syscall",
    stdout: "",
    stderr: "npm error code E503\nnpm error syscall connect"
  }
]);

export function hardNpmEnvelopeMutations(fixture) {
  return [
    {
      label: `${fixture.label} with a hard authentication root`,
      stdout: fixture.stdout,
      stderr: fixture.stderr.replace("npm error code ECONNREFUSED", "npm error code E401")
    },
    {
      label: `${fixture.label} with a mixed certificate root reason`,
      stdout: fixture.stdout,
      stderr: fixture.stderr.replace(
        "reason: connect ECONNREFUSED 127.0.0.1:9",
        "reason: certificate verification failed"
      )
    },
    {
      label: `${fixture.label} with an unknown context code`,
      stdout: fixture.stdout,
      stderr: fixture.stderr.replace("code: 'ECONNREFUSED',", "code: 'EUNKNOWN',")
    }
  ];
}
