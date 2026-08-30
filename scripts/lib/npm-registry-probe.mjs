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
const TRANSIENT_REGISTRY_HTTP_PATTERN =
  /\b(?:500 Internal Server Error|502 Bad Gateway|503 Service Unavailable|504 Gateway Timeout)\b/iu;
const TRANSIENT_REGISTRY_HTTP_DIAGNOSTIC_PATTERN =
  /^(?:500 Internal Server Error|502 Bad Gateway|503 Service Unavailable|504 Gateway Timeout)(?:\s+-\s+(?:GET|HEAD|POST)\s+https?:\/\/\S+)?$/iu;
const NODE_NETWORK_ENDPOINT_SOURCE = String.raw`(?:\d{1,3}(?:\.\d{1,3}){3}|\[[0-9A-F:]+\]|[0-9A-F]*:[0-9A-F:]+):\d+`;
const TRANSIENT_REGISTRY_OPERATION_DIAGNOSTIC_PATTERN = new RegExp(
  String.raw`^(?:connect (?:ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH)(?: ${NODE_NETWORK_ENDPOINT_SOURCE}(?: - Local \(${NODE_NETWORK_ENDPOINT_SOURCE}\))?)?|(?:read|write) (?:ECONNRESET|ETIMEDOUT)|getaddrinfo (?:EAI_AGAIN|ENOTFOUND) [A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?)$`,
  "iu"
);
const ERROR_CODE_PATTERN = /\bE[A-Z0-9][A-Z0-9_]*\b/gu;
const NPM_ERROR_PREFIX_PATTERN = /^npm (?:error|ERR!)\s+/iu;

function isJsonStructure(line) {
  return ["{", "}", "[", "]", ",", "},", "],"].includes(line) || /^"error"\s*:\s*\{\s*,?$/u.test(line);
}

function isPlainTransientEvidence(value) {
  const codes = [...value.matchAll(ERROR_CODE_PATTERN)].map((match) => match[0].toUpperCase());
  if (codes.some((code) => !TRANSIENT_REGISTRY_ERROR_CODES.has(code))) return false;
  if (TRANSIENT_REGISTRY_HTTP_DIAGNOSTIC_PATTERN.test(value)) return true;
  const requestFailure = /^request to \S+ failed, reason:\s+(.+)$/iu.exec(value);
  if (requestFailure) return TRANSIENT_REGISTRY_OPERATION_DIAGNOSTIC_PATTERN.test(requestFailure[1]);
  return TRANSIENT_REGISTRY_OPERATION_DIAGNOSTIC_PATTERN.test(value);
}

function isRecognizedTransientDiagnostic(line) {
  const codes = [...line.matchAll(ERROR_CODE_PATTERN)].map((match) => match[0].toUpperCase());
  if (codes.some((code) => !TRANSIENT_REGISTRY_ERROR_CODES.has(code))) return false;

  const npmMatch = NPM_ERROR_PREFIX_PATTERN.exec(line);
  if (npmMatch) {
    const diagnostic = line.slice(npmMatch[0].length).trim();
    if (/^(?:code|errno)\s+(?:EAI_AGAIN|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|E50[0234])$/iu.test(diagnostic)) return true;
    if (/^syscall\s+(?:getaddrinfo|connect|read|write)$/iu.test(diagnostic)) return true;
    if (/^A complete log of this run can be found in:\s+.+-debug-\d+\.log$/iu.test(diagnostic)) return true;
    if (/^network (?:This is a problem related to network connectivity\.|In most cases you are behind a proxy or have bad network settings\.|If you are behind a proxy, please make sure that the 'proxy' config is set properly\.\s+See: 'npm help config')$/iu.test(diagnostic)) return true;
    return isPlainTransientEvidence(diagnostic);
  }

  if (isJsonStructure(line)) return true;
  if (/^"code"\s*:\s*"(?:EAI_AGAIN|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|E50[0234])"\s*,?$/iu.test(line)) return true;
  const jsonDiagnostic = /^"(?:summary|detail)"\s*:\s*("(?:[^"\\]|\\.)*")\s*,?$/iu.exec(line);
  if (jsonDiagnostic) {
    let value;
    try {
      value = JSON.parse(jsonDiagnostic[1]);
    } catch {
      return false;
    }
    return value.split("\n").filter(Boolean).every(isPlainTransientEvidence);
  }
  return isPlainTransientEvidence(line);
}

function isTransientRegistryFailure(output) {
  if (HARD_REGISTRY_FAILURE_PATTERNS.some((pattern) => pattern.test(output))) return false;
  const allCodes = [...output.matchAll(ERROR_CODE_PATTERN)].map((match) => match[0].toUpperCase());
  if (allCodes.some((code) => !TRANSIENT_REGISTRY_ERROR_CODES.has(code))) return false;

  const lines = output.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
  if (lines.length === 0 || !lines.every(isRecognizedTransientDiagnostic)) return false;
  return allCodes.length > 0 || TRANSIENT_REGISTRY_HTTP_PATTERN.test(output);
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
    const output = `${String(result.stdout ?? "")}\n${String(result.stderr ?? "")}`;
    if (isTransientRegistryFailure(output)) return { skipped: true };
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
