import type { SpeechProviderPlugin } from "openclaw/plugin-sdk/core";

import { ROUTER_PROVIDER_ID } from "./constants.js";
import type { RouteKey } from "./constants.js";
import { asRecord, resolveRouterConfig, routeOverrides } from "./config.js";
import { detectReplyLanguage } from "./detect.js";

type BufferedRequest = Parameters<SpeechProviderPlugin["synthesize"]>[0];
type BufferedResult = Awaited<ReturnType<SpeechProviderPlugin["synthesize"]>>;
type StreamRequest = Parameters<NonNullable<SpeechProviderPlugin["streamSynthesize"]>>[0];
type StreamResult = Awaited<ReturnType<NonNullable<SpeechProviderPlugin["streamSynthesize"]>>>;
type TelephonyRequest = Parameters<NonNullable<SpeechProviderPlugin["synthesizeTelephony"]>>[0];
type TelephonyResult = Awaited<ReturnType<NonNullable<SpeechProviderPlugin["synthesizeTelephony"]>>>;

export interface RouterDependencies {
  getProvider: (providerId: string, cfg: BufferedRequest["cfg"]) => SpeechProviderPlugin | undefined;
  canonicalizeProviderId: (providerId: string, cfg: BufferedRequest["cfg"]) => string | undefined;
  debug?: (message: string) => void;
}

interface ResolvedRoute {
  routeLanguage: RouteKey | "fallback";
  providerId: string;
  provider: SpeechProviderPlugin;
  providerConfig: Record<string, unknown>;
  providerOverrides: Record<string, unknown>;
}

function targetProviderRawConfig(cfg: BufferedRequest["cfg"], suppliedId: string, canonicalId: string): Record<string, unknown> {
  const tts = asRecord((cfg as { tts?: unknown }).tts);
  const providers = asRecord(tts?.providers);
  return {
    ...(asRecord(providers?.[canonicalId]) ?? asRecord(providers?.[suppliedId]) ?? {})
  };
}

function unsupported(providerId: string, capability: "streaming" | "telephony"): Error {
  return new Error(`Speech provider "${providerId}" does not support ${capability} synthesis required by this request.`);
}

/** Builds the registered provider and keeps registry access injectable for deterministic tests. */
export function createLanguageRouterProvider(dependencies: RouterDependencies): SpeechProviderPlugin {
  function resolve(req: BufferedRequest): ResolvedRoute {
    const config = resolveRouterConfig(req.cfg, req.providerConfig);
    const detection = detectReplyLanguage(req.text);
    const routeLanguage = detection.language && config.routes[detection.language]
      ? detection.language
      : "fallback";
    const route = routeLanguage === "fallback" ? config.fallback : config.routes[routeLanguage];
    if (!route) throw new Error(`No route is configured for detected language "${routeLanguage}".`);

    const canonicalId = dependencies.canonicalizeProviderId(route.provider, req.cfg) ?? route.provider;
    if (canonicalId === ROUTER_PROVIDER_ID || route.provider === ROUTER_PROVIDER_ID) {
      throw new Error(`Route "${routeLanguage}" targets "${ROUTER_PROVIDER_ID}", which would recurse. Select a different speech provider.`);
    }

    const provider = dependencies.getProvider(canonicalId, req.cfg);
    if (!provider) {
      throw new Error(`Route "${routeLanguage}" references unknown speech provider "${route.provider}". Install and enable that provider first.`);
    }

    const rawConfig = targetProviderRawConfig(req.cfg, route.provider, canonicalId);
    const providerConfig = provider.resolveConfig
      ? provider.resolveConfig({ cfg: req.cfg, rawConfig, timeoutMs: req.timeoutMs })
      : rawConfig;

    if (!provider.isConfigured({ cfg: req.cfg, providerConfig, timeoutMs: req.timeoutMs })) {
      throw new Error(`Route "${routeLanguage}" selects speech provider "${canonicalId}", but it is not configured.`);
    }

    if (config.debug) {
      dependencies.debug?.(`tts-language-router route language=${detection.language ?? "fallback"} category=${detection.category} confidence=${detection.confidence.toFixed(2)} provider=${canonicalId}`);
    }

    return {
      routeLanguage,
      providerId: canonicalId,
      provider,
      providerConfig,
      providerOverrides: routeOverrides(route, req.providerOverrides)
    };
  }

  async function synthesize(req: BufferedRequest): Promise<BufferedResult> {
    const selected = resolve(req);
    try {
      // Preserve the original target (audio-file or voice-note) and return the
      // target provider result untouched, including voice-note metadata.
      return await selected.provider.synthesize({
        ...req,
        providerConfig: selected.providerConfig,
        providerOverrides: selected.providerOverrides
      });
    } catch {
      throw new Error(`Synthesis delegated to speech provider "${selected.providerId}" failed for route "${selected.routeLanguage}".`);
    }
  }

  async function streamSynthesize(req: StreamRequest): Promise<StreamResult> {
    const selected = resolve(req);
    if (!selected.provider.streamSynthesize) throw unsupported(selected.providerId, "streaming");
    try {
      return await selected.provider.streamSynthesize({
        ...req,
        providerConfig: selected.providerConfig,
        providerOverrides: selected.providerOverrides
      });
    } catch {
      throw new Error(`Streaming synthesis delegated to speech provider "${selected.providerId}" failed for route "${selected.routeLanguage}".`);
    }
  }

  async function synthesizeTelephony(req: TelephonyRequest): Promise<TelephonyResult> {
    const selected = resolve({ ...req, target: "telephony" });
    if (!selected.provider.synthesizeTelephony) throw unsupported(selected.providerId, "telephony");
    try {
      return await selected.provider.synthesizeTelephony({
        ...req,
        providerConfig: selected.providerConfig,
        providerOverrides: selected.providerOverrides
      });
    } catch {
      throw new Error(`Telephony synthesis delegated to speech provider "${selected.providerId}" failed for route "${selected.routeLanguage}".`);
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
