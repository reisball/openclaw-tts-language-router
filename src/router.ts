import type { SpeechProviderPlugin } from "openclaw/plugin-sdk/core";

import { audioResponseStream, discardBody, MAX_AUDIO_RESPONSE_BYTES, readAudioResponse } from "./audio.js";
import type { BoundedAudioStream, FetchLike, FetchResponse } from "./audio.js";
import type { BackendProfile, RouteConfig, RouterConfig, SpeechFormat, UnknownRecord } from "./config.js";
import { resolveRouterConfig, routeOverrides } from "./config.js";
import { validateEndpoint } from "./config.js";
import type { RouteKey } from "./constants.js";
import { ROUTER_PROVIDER_ID } from "./constants.js";
import { localLanguageDetector, type LanguageDetector } from "./detect.js";
import { transcodeVoiceNote } from "./transcode.js";

type BufferedRequest = Parameters<SpeechProviderPlugin["synthesize"]>[0];
type BufferedResult = Awaited<ReturnType<SpeechProviderPlugin["synthesize"]>>;
type StreamRequest = Parameters<NonNullable<SpeechProviderPlugin["streamSynthesize"]>>[0];
type StreamResult = Awaited<ReturnType<NonNullable<SpeechProviderPlugin["streamSynthesize"]>>>;
type TelephonyRequest = Parameters<NonNullable<SpeechProviderPlugin["synthesizeTelephony"]>>[0];
type TelephonyResult = Awaited<ReturnType<NonNullable<SpeechProviderPlugin["synthesizeTelephony"]>>>;
type BackendRequest = Pick<BufferedRequest, "text" | "providerOverrides" | "timeoutMs">;

export type { FetchLike, FetchResponse };

export interface RouterDependencies {
  fetch: FetchLike;
  detector?: LanguageDetector;
  debug?: (message: string) => void;
  spawnOpusenc?: Parameters<typeof transcodeVoiceNote>[2];
}

interface ResolvedRoute {
  routeLanguage: RouteKey | "fallback";
  profileId: string;
  profile: BackendProfile;
  route: RouteConfig;
  config: RouterConfig;
}

interface BackendResponse {
  response: FetchResponse;
  format: SpeechFormat;
}

/**
 * Backend HTTP redirects are always rejected, never followed — native fetch
 * refusal is primary (`redirect: "error"`) and the full 3xx class is a
 * belt-and-suspenders guard for any transport that resolves without applying
 * that mode, including a 3xx reported with `ok: true`. No redirect target is
 * resolved, and credentials or headers are never re-sent to any other origin.
 */
function isRedirectStatus(status: number): boolean {
  return status >= 300 && status < 400;
}

const EXTENSIONS: Readonly<Record<SpeechFormat, string>> = {
  mp3: ".mp3",
  opus: ".opus",
  wav: ".wav",
  aac: ".aac",
  flac: ".flac",
  pcm: ".pcm",
  ulaw: ".ulaw"
};

function selectRoute(config: RouterConfig, language: RouteKey | undefined): { routeLanguage: RouteKey | "fallback"; route: RouteConfig } {
  if (!language) return { routeLanguage: "fallback", route: config.fallback };
  if (language === "zh-CN") return { routeLanguage: language, route: config.routes["zh-CN"] ?? config.routes.zh! };
  if (language === "zh-TW") return { routeLanguage: language, route: config.routes["zh-TW"] ?? config.routes.zh! };
  const route = config.routes[language];
  return route ? { routeLanguage: language, route } : { routeLanguage: "fallback", route: config.fallback };
}

function outputFormat(profile: BackendProfile, target: BufferedRequest["target"]): SpeechFormat {
  if (target === "voice-note") return profile.voiceNoteResponseFormat ?? profile.responseFormat ?? "opus";
  return profile.responseFormat ?? "mp3";
}

function needsVoiceNoteTranscode(profile: BackendProfile, target: BufferedRequest["target"]): boolean {
  return target === "voice-note" && profile.voiceNoteTranscode !== undefined;
}

function remainingTimeout(deadline: number): number {
  return deadline - Date.now();
}

function backendFailure(profileId: string, routeLanguage: string): Error {
  return new Error(`Synthesis through backend profile "${profileId}" failed for route "${routeLanguage}".`);
}

function unsupported(profileId: string, capability: "streaming" | "telephony"): Error {
  return new Error(`Backend profile "${profileId}" does not support ${capability} synthesis required by this request.`);
}

function requestBody(req: BackendRequest, profile: BackendProfile, route: RouteConfig, format: SpeechFormat): string {
  const requestOverrides = routeOverrides(profile, route, req.providerOverrides as UnknownRecord | undefined);
  return JSON.stringify({
    ...requestOverrides,
    model: route.model ?? profile.model,
    input: req.text,
    voice: route.voice ?? profile.voice,
    response_format: format
  });
}

function headers(profile: BackendProfile): Record<string, string> {
  return {
    "content-type": "application/json",
    ...(profile.apiKey ? { authorization: `Bearer ${profile.apiKey}` } : {}),
    ...(profile.headers ?? {})
  };
}

/**
 * A self-contained OpenAI-compatible HTTP transport. It deliberately does not
 * look up or invoke arbitrary registered providers: beta.2 exposes registration
 * publicly, but not a public third-party registry/delegation contract.
 */
export function createLanguageRouterProvider(dependencies: RouterDependencies): SpeechProviderPlugin {
  function resolve(req: BufferedRequest): ResolvedRoute {
    const config = resolveRouterConfig(req.cfg, req.providerConfig);
    const detection = (dependencies.detector ?? localLanguageDetector).detect(req.text, "reply");
    const selection = selectRoute(config, detection.language);
    const profile = config.profiles[selection.route.profile];
    if (!profile) {
      throw new Error(`Route "${selection.routeLanguage}" references unknown backend profile "${selection.route.profile}".`);
    }
    if (config.debug) {
      dependencies.debug?.(`tts-language-router route language=${detection.language ?? "fallback"} category=${detection.category} confidence=${detection.confidence.toFixed(2)} profile=${selection.route.profile}`);
    }
    return { ...selection, profileId: selection.route.profile, profile, config };
  }

  async function send(req: BackendRequest, selected: ResolvedRoute, format: SpeechFormat, deadline: number): Promise<BackendResponse> {
    try {
      const timeoutMs = remainingTimeout(deadline);
      if (timeoutMs <= 0) throw new Error("deadline exceeded");
      const endpoint = validateEndpoint(selected.profile.endpoint, `profiles.${selected.profileId}.endpoint`);
      const response = await dependencies.fetch(endpoint, {
        method: "POST",
        headers: headers(selected.profile),
        body: requestBody(req, selected.profile, selected.route, format),
        signal: AbortSignal.timeout(timeoutMs),
        redirect: "error"
      });
      if (isRedirectStatus(response.status)) {
        await discardBody(response, deadline);
        throw new Error("backend redirect");
      }
      if (!response.ok) {
        await discardBody(response, deadline);
        throw new Error(`HTTP ${response.status}`);
      }
      return { response, format };
    } catch {
      throw backendFailure(selected.profileId, selected.routeLanguage);
    }
  }

  async function synthesize(req: BufferedRequest): Promise<BufferedResult> {
    const selected = resolve(req);
    const deadline = Date.now() + req.timeoutMs;
    const sourceFormat = outputFormat(selected.profile, req.target);
    const { response, format } = await send(req, selected, sourceFormat, deadline);
    try {
      const audioBuffer = await readAudioResponse(response, { maxBytes: MAX_AUDIO_RESPONSE_BYTES, timeoutMs: remainingTimeout(deadline) });
      if (needsVoiceNoteTranscode(selected.profile, req.target)) {
        const transcode = selected.profile.voiceNoteTranscode!;
        const voiceNote = await transcodeVoiceNote(audioBuffer, {
          opusencPath: transcode.opusencPath,
          bitrateKbps: transcode.bitrateKbps,
          inputFormat: format,
          timeoutMs: remainingTimeout(deadline)
        }, dependencies.spawnOpusenc);
        return { audioBuffer: voiceNote, outputFormat: "opus", fileExtension: ".opus", voiceCompatible: true };
      }
      return {
        audioBuffer,
        outputFormat: format,
        fileExtension: EXTENSIONS[format],
        voiceCompatible: format === "opus"
      };
    } catch {
      throw backendFailure(selected.profileId, selected.routeLanguage);
    }
  }

  async function streamSynthesize(req: StreamRequest): Promise<StreamResult> {
    const selected = resolve(req);
    if (needsVoiceNoteTranscode(selected.profile, req.target)) {
      throw new Error(`Backend profile "${selected.profileId}" uses buffered voice-note transcoding and cannot stream voice-note synthesis.`);
    }
    if (!selected.profile.streaming) throw unsupported(selected.profileId, "streaming");
    const deadline = Date.now() + req.timeoutMs;
    const { response, format } = await send(req, selected, outputFormat(selected.profile, req.target), deadline);
    let bounded: BoundedAudioStream;
    try {
      bounded = await audioResponseStream(response, { maxBytes: MAX_AUDIO_RESPONSE_BYTES, deadline });
    } catch {
      throw backendFailure(selected.profileId, selected.routeLanguage);
    }
    return {
      audioStream: bounded.stream,
      outputFormat: format,
      fileExtension: EXTENSIONS[format],
      voiceCompatible: format === "opus",
      release: bounded.release
    };
  }

  async function synthesizeTelephony(req: TelephonyRequest): Promise<TelephonyResult> {
    const selected = resolve({ ...req, target: "telephony" });
    if (!selected.profile.telephony) throw unsupported(selected.profileId, "telephony");
    const deadline = Date.now() + req.timeoutMs;
    const { response, format } = await send(req, selected, selected.profile.telephony.responseFormat, deadline);
    try {
      const audioBuffer = await readAudioResponse(response, { maxBytes: MAX_AUDIO_RESPONSE_BYTES, timeoutMs: remainingTimeout(deadline) });
      return {
        audioBuffer,
        outputFormat: format,
        sampleRate: selected.profile.telephony.sampleRate
      };
    } catch {
      throw backendFailure(selected.profileId, selected.routeLanguage);
    }
  }

  return {
    id: ROUTER_PROVIDER_ID,
    label: "TTS Language Router",
    isConfigured: (ctx) => {
      try {
        resolveRouterConfig(ctx.cfg, ctx.providerConfig);
        return true;
      } catch {
        return false;
      }
    },
    resolveConfig: (ctx) => resolveRouterConfig(ctx.cfg, ctx.rawConfig),
    synthesize,
    streamSynthesize,
    synthesizeTelephony
  };
}
