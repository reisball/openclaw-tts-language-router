/**
 * The pinned OpenClaw host ships `openclaw/plugin-sdk/json-schema-runtime`
 * (its public plugin-config schema validator, the same one the plugin loader
 * applies to `configSchema`) without type declarations. This test-local
 * declaration types just the surface the regression tests use; it never
 * ships in the packed artifact and is not imported by plugin runtime code.
 */
declare module "openclaw/plugin-sdk/json-schema-runtime" {
  export interface JsonSchemaValidationResult {
    ok: boolean;
    value?: unknown;
    errors?: Array<{ path: string; message: string; text: string }>;
  }
  export function validateJsonSchemaValue(params: {
    schema: Record<string, unknown>;
    value?: unknown;
    cacheKey?: string;
    applyDefaults?: boolean;
    cache?: boolean;
  }): JsonSchemaValidationResult;
}