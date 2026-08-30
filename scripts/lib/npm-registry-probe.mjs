const HARD_REGISTRY_FAILURE_PATTERNS = [
  /\bE40[134]\b/u,
  /\b(?:401 Unauthorized|403 Forbidden|404 Not Found)\b/iu,
  /\b(?:ENEEDAUTH|EAUTH[A-Z_]*|EOTP|ERR_INVALID_AUTH)\b/u,
  /\b(?:unable to authenticate|authentication (?:failed|required)|authorization (?:failed|required))\b/iu,
  /\bexpired or revoked token\b/iu,
  /\b(?:expired|revoked)\s+(?:authentication\s+)?token\b/iu,
  /\btoken\s+(?:has\s+)?(?:expired|been revoked)\b/iu,
  /\b(?:ETARGET|ENOVERSIONS)\b/u,
  /\b(?:no matching version found|no match found for version|package or version not found)\b/iu,
  /\b(?:ECONFIG|ERR_INVALID_ARG(?:_[A-Z]+)?|ERR_INVALID_URL)\b/u,
  /\b(?:invalid|malformed|unknown|unsupported)\s+(?:npm\s+)?config(?:uration)?\b/iu
];

const TRANSIENT_REGISTRY_ERROR_CODES = new Set([
  "EAI_AGAIN",
  "ENOTFOUND",
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "E500",
  "E502",
  "E503",
  "E504"
]);
const TRANSIENT_NETWORK_ERROR_CODES = new Set([
  "EAI_AGAIN",
  "ENOTFOUND",
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH"
]);
const NODE_NETWORK_ENDPOINT_SOURCE = String.raw`(?:\d{1,3}(?:\.\d{1,3}){3}|\[[0-9A-F:]+\]|[0-9A-F]*:[0-9A-F:]+):\d+`;
const TRANSIENT_REGISTRY_OPERATION_DIAGNOSTIC_PATTERN = new RegExp(
  String.raw`^(?:connect (?:ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH)(?: ${NODE_NETWORK_ENDPOINT_SOURCE}(?: - Local \(${NODE_NETWORK_ENDPOINT_SOURCE}\))?)?|(?:read|write) (?:ECONNRESET|ETIMEDOUT)|getaddrinfo (?:EAI_AGAIN|ENOTFOUND) [A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?)$`,
  "iu"
);
const ERROR_CODE_PATTERN = /\bE[A-Z0-9][A-Z0-9_]*\b/gu;
const TRANSIENT_ROOT_OPERATIONS = new Map([
  ["EAI_AGAIN", new Set(["getaddrinfo"])],
  ["ENOTFOUND", new Set(["getaddrinfo"])],
  ["ECONNREFUSED", new Set(["connect"])],
  ["ECONNRESET", new Set(["connect", "read", "write"])],
  ["ETIMEDOUT", new Set(["connect", "read", "write"])],
  ["EHOSTUNREACH", new Set(["connect"])],
  ["ENETUNREACH", new Set(["connect"])],
  ["E500", new Set()],
  ["E502", new Set()],
  ["E503", new Set()],
  ["E504", new Set()]
]);

function normalizeTransientCode(value) {
  const code = value.toUpperCase();
  return TRANSIENT_REGISTRY_ERROR_CODES.has(code) ? code : null;
}

function parseTransientOperation(value) {
  if (!TRANSIENT_REGISTRY_OPERATION_DIAGNOSTIC_PATTERN.test(value)) return null;
  const codeMatch = [...value.matchAll(ERROR_CODE_PATTERN)][0];
  const root = codeMatch ? normalizeTransientCode(codeMatch[0]) : null;
  const operation = /^(connect|read|write|getaddrinfo)\b/iu.exec(value)?.[1].toLowerCase();
  return root && operation ? { root, operation } : null;
}

function parsePlainTransientEvidence(value) {
  const http = /^(500 Internal Server Error|502 Bad Gateway|503 Service Unavailable|504 Gateway Timeout)(?:\s+-\s+(?:GET|HEAD|POST)\s+https?:\/\/\S+)?$/iu.exec(value);
  if (http) return { root: `E${http[1].slice(0, 3)}` };
  const requestFailure = /^request to \S+ failed, reason:\s+(.+)$/iu.exec(value);
  return parseTransientOperation(requestFailure?.[1] ?? value);
}

function isPlainTransientEvidence(value) {
  return parsePlainTransientEvidence(value) !== null;
}

const NPM_PROXY_HELP = "If you are behind a proxy, please make sure that the 'proxy' config is set properly.  See: 'npm help config'";
const NPM_PROXY_HELP_LINES = [
  "If you are behind a proxy, please make sure that the",
  "'proxy' config is set properly.  See: 'npm help config'"
];
const CANONICAL_FETCH_STACK_PATTERNS = [
  /^at ClientRequest\.<anonymous> \((?:[A-Z]:[\\/]|\/).+[\\/]npm[\\/]node_modules[\\/]minipass-fetch[\\/]lib[\\/]index\.js:\d+:\d+\)$/iu,
  /^at ClientRequest\.emit \(node:events:\d+:\d+\)$/u,
  /^at emitErrorEvent \(node:_http_client:\d+:\d+\)$/u,
  /^at _destroy \(node:_http_client:\d+:\d+\)$/u,
  /^at onSocketNT \(node:_http_client:\d+:\d+\)$/u,
  /^at process\.processTicksAndRejections \(node:internal\/process\/task_queues:\d+:\d+\) \{$/u
];

function hasExactKeys(value, expectedKeys) {
  return typeof value === "object" && value !== null && !Array.isArray(value) &&
    Object.keys(value).sort().join("\0") === [...expectedKeys].sort().join("\0");
}

function parseCanonicalFetchError(value) {
  const match = /^FetchError: request to (https?:\/\/\S+) failed, reason: (.+)$/u.exec(value);
  if (!match || !isPlainTransientEvidence(match[2])) return null;
  const codes = [...match[2].matchAll(ERROR_CODE_PATTERN)].map((entry) => entry[0].toUpperCase());
  if (codes.length !== 1 || !TRANSIENT_NETWORK_ERROR_CODES.has(codes[0])) return null;
  return { requestUrl: match[1], reason: match[2], code: codes[0] };
}

function parseCanonicalNpmJsonEnvelope(stdout) {
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!hasExactKeys(parsed, ["error"]) || !hasExactKeys(parsed.error, ["code", "summary", "detail"])) return null;
  const { code, summary, detail } = parsed.error;
  if (typeof code !== "string" || typeof summary !== "string" || typeof detail !== "string") return null;
  const fetchError = parseCanonicalFetchError(summary);
  if (!fetchError || code !== fetchError.code) return null;
  if (detail !== NPM_PROXY_HELP && detail !== NPM_PROXY_HELP_LINES.join("\n")) return null;
  return { ...fetchError, proxyHelp: detail };
}

function parseNpmErrorDiagnostics(stderr) {
  if (stderr.length === 0 || !stderr.endsWith("\n")) return null;
  const diagnostics = [];
  for (const line of stderr.slice(0, -1).split(/\r?\n/u)) {
    const match = /^npm (?:error|ERR!)(?:\s+(.*))?$/u.exec(line);
    if (!match) return null;
    diagnostics.push((match[1] ?? "").trim());
  }
  return diagnostics;
}

function isCanonicalNpmFetchEnvelope(stdout, stderr) {
  const jsonEnvelope = parseCanonicalNpmJsonEnvelope(stdout);
  const diagnostics = parseNpmErrorDiagnostics(stderr);
  if (!jsonEnvelope || !diagnostics || ![20, 21].includes(diagnostics.length)) return false;

  const code = /^code ([A-Z0-9_]+)$/u.exec(diagnostics[0])?.[1];
  const syscall = /^syscall (connect)$/u.exec(diagnostics[1])?.[1];
  const errno = /^errno ([A-Z0-9_]+)$/u.exec(diagnostics[2])?.[1];
  const stderrFetchError = parseCanonicalFetchError(diagnostics[3]);
  if (!code || !syscall || !errno || !stderrFetchError) return false;
  if (code !== errno || code !== stderrFetchError.code || code !== jsonEnvelope.code) return false;
  if (!CANONICAL_FETCH_STACK_PATTERNS.every((pattern, index) => pattern.test(diagnostics[index + 4]))) return false;

  const contextCode = /^code: '([A-Z0-9_]+)',$/u.exec(diagnostics[10])?.[1];
  const contextErrno = /^errno: '([A-Z0-9_]+)',$/u.exec(diagnostics[11])?.[1];
  const contextSyscall = /^syscall: '(connect)',$/u.exec(diagnostics[12])?.[1];
  const address = /^address: '([^']+)',$/u.exec(diagnostics[13])?.[1];
  const portText = /^port: (\d+),$/u.exec(diagnostics[14])?.[1];
  const type = /^type: '(system)'$/u.exec(diagnostics[15])?.[1];
  const port = Number(portText);
  if (contextCode !== code || contextErrno !== code || contextSyscall !== syscall || type !== "system") return false;
  if (!address || !/^(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9A-F:]+)$/iu.test(address)) return false;
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) return false;
  if (diagnostics[16] !== "}" || diagnostics[17] !== "") return false;
  if (!stderrFetchError.reason.endsWith(`${address}:${port}`) ||
    stderrFetchError.requestUrl !== jsonEnvelope.requestUrl || stderrFetchError.reason !== jsonEnvelope.reason) return false;

  const trailing = diagnostics.slice(18);
  const logPattern = /^A complete log of this run can be found in:\s+.+-debug-\d+\.log$/iu;
  if (trailing.length === 2) {
    return jsonEnvelope.proxyHelp === NPM_PROXY_HELP && trailing[0] === NPM_PROXY_HELP && logPattern.test(trailing[1]);
  }
  return jsonEnvelope.proxyHelp === NPM_PROXY_HELP_LINES.join("\n") && trailing.length === 3 &&
    trailing[0] === NPM_PROXY_HELP_LINES[0] && trailing[1] === NPM_PROXY_HELP_LINES[1] && logPattern.test(trailing[2]);
}

function parseFallbackJsonDocument(stdout) {
  if (stdout.trim().length === 0) return [];
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!hasExactKeys(parsed, ["error"]) || !hasExactKeys(parsed.error, ["code", "summary", "detail"])) return null;
  const { code, summary, detail } = parsed.error;
  if (typeof code !== "string" || typeof summary !== "string" || typeof detail !== "string") return null;
  const root = normalizeTransientCode(code);
  if (!root) return null;

  const observations = [{ root }];
  for (const diagnostic of [summary, detail].flatMap((value) => value.split("\n")).filter(Boolean)) {
    const observation = parsePlainTransientEvidence(diagnostic);
    if (!observation) return null;
    observations.push(observation);
  }
  return observations.length > 1 ? observations : null;
}

function parseFallbackStderrDocument(stderr) {
  const observations = [];
  for (const rawLine of stderr.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    const npmMatch = /^npm (?:error|ERR!)(?:\s+(.*))?$/iu.exec(line);
    if (npmMatch && !npmMatch[1]) return null;
    const diagnostic = npmMatch ? npmMatch[1].trim() : line;

    const codeField = npmMatch ? /^(code|errno)\s+([A-Z0-9_]+)$/iu.exec(diagnostic) : null;
    if (codeField) {
      const root = normalizeTransientCode(codeField[2]);
      if (!root) return null;
      observations.push({ root });
      continue;
    }
    const syscallField = npmMatch ? /^syscall\s+(getaddrinfo|connect|read|write)$/iu.exec(diagnostic) : null;
    if (syscallField) {
      observations.push({ syscall: syscallField[1].toLowerCase() });
      continue;
    }
    if (npmMatch && (/^A complete log of this run can be found in:\s+.+-debug-\d+\.log$/iu.test(diagnostic) ||
      /^network (?:This is a problem related to network connectivity\.|In most cases you are behind a proxy or have bad network settings\.|If you are behind a proxy, please make sure that the 'proxy' config is set properly\.\s+See: 'npm help config')$/iu.test(diagnostic))) {
      observations.push({});
      continue;
    }
    const observation = parsePlainTransientEvidence(diagnostic);
    if (!observation) return null;
    observations.push(observation);
  }
  return observations;
}

function hasOneCompatibleTransientRoot(observations) {
  const roots = new Set(observations.map(({ root }) => root).filter(Boolean));
  if (roots.size !== 1) return false;
  const [root] = roots;
  const compatibleOperations = TRANSIENT_ROOT_OPERATIONS.get(root);
  const operations = new Set(observations.map(({ operation }) => operation).filter(Boolean));
  const syscalls = new Set(observations.map(({ syscall }) => syscall).filter(Boolean));
  if (operations.size > 1 || syscalls.size > 1) return false;
  if (![...operations, ...syscalls].every((operation) => compatibleOperations.has(operation))) return false;
  return operations.size === 0 || syscalls.size === 0 || [...operations][0] === [...syscalls][0];
}

function isFallbackTransientDocument(stdout, stderr) {
  const jsonObservations = parseFallbackJsonDocument(stdout);
  const stderrObservations = parseFallbackStderrDocument(stderr);
  if (!jsonObservations || !stderrObservations) return false;
  const observations = [...jsonObservations, ...stderrObservations];
  return observations.length > 0 && hasOneCompatibleTransientRoot(observations);
}

function isTransientRegistryFailure(stdout, stderr) {
  const output = `${stdout}\n${stderr}`;
  if (HARD_REGISTRY_FAILURE_PATTERNS.some((pattern) => pattern.test(output))) return false;
  const allCodes = [...output.matchAll(ERROR_CODE_PATTERN)].map((match) => match[0].toUpperCase());
  if (allCodes.some((code) => !TRANSIENT_REGISTRY_ERROR_CODES.has(code))) return false;
  if (isCanonicalNpmFetchEnvelope(stdout, stderr)) return true;
  return isFallbackTransientDocument(stdout, stderr);
}

export function evaluateNpmViewVersionProbe(result, { expectedVersion, label = "npm registry probe" }) {
  if (result.error) {
    throw new Error(`${label} could not be started or completed.`, { cause: result.error });
  }
  if (result.signal != null || !Number.isInteger(result.status)) {
    throw new Error(
      `${label} did not complete normally (status=${String(result.status)}, signal=${String(result.signal)}).`
    );
  }
  if (result.status !== 0) {
    const stdout = String(result.stdout ?? "");
    const stderr = String(result.stderr ?? "");
    if (isTransientRegistryFailure(stdout, stderr)) return { skipped: true };
    throw new Error(`${label} failed with status ${String(result.status)} and was not a recognized transient registry failure.`);
  }

  let version;
  try {
    version = JSON.parse(String(result.stdout ?? ""));
  } catch (error) {
    throw new Error(`${label} did not return JSON.`, { cause: error });
  }
  if (version !== expectedVersion) {
    throw new Error(`${label} returned unexpected OpenClaw version: ${String(version)}`);
  }
  return { skipped: false };
}
