/**
 * How much of a request body Next copies for src/proxy.ts before the proxy runs
 * (`experimental.proxyClientMaxBodySize`, default 10 MB; #2351). `/api` is
 * outside the proxy matcher, so the largest body the proxy still sees is a
 * Server Action (1 MB by default); 2 MB covers it.
 *
 * Imported by next.config.ts: no path aliases, no runtime imports.
 */
export const PROXY_BODY_LIMIT_BYTES = 2 * 1024 * 1024;

/** Next's Server Action body limit when `serverActions.bodySizeLimit` is unset. */
export const SERVER_ACTION_DEFAULT_BYTES = 1024 * 1024;
