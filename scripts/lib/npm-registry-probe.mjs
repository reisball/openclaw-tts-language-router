const HARD_REGISTRY_FAILURE_PATTERNS = [
  /\bE40[134]\b/u,
  /\b(?:401 Unauthorized|403 Forbidden|404 Not Found)\b/iu,
  /\b(?:ENEEDAUTH|EAUTH[A-Z_]*|EOTP|ERR_INVALID_AUTH)\b/u,
  /\b(?:unable to authenticate|authentication (?:failed|required)|authorization (?:failed|required))\b/iu,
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

function isTransientRegistryFailure(output) {
  if (HARD_REGISTRY_FAILURE_PATTERNS.some((pattern) => pattern.test(output))) return false;
  const errorCodes = [...output.matchAll(/\bnpm (?:error|ERR!) code ([A-Z][A-Z0-9_]*)\b/giu)]
    .map((match) => match[1].toUpperCase());
  if (errorCodes.length > 0) {
    return errorCodes.every((code) => TRANSIENT_REGISTRY_ERROR_CODES.has(code));
  }
  return TRANSIENT_REGISTRY_HTTP_PATTERN.test(output);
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
