/**
 * The four baseline security headers Traefik adds on every Docker-hosted host
 * (`secure-headers` middleware, infra/docker/docker-compose.prod.yml). A site
 * served by a Cloudflare Worker bypasses Traefik, so its `next.config.ts`
 * `headers()` must send them itself (#3366). Values match Traefik exactly, so
 * a Docker-hosted app that also sends them behind Traefik produces the same
 * single value (Traefik's headers middleware sets, it does not append).
 */

export interface SecurityHeader {
  key: string;
  value: string;
}

export function baselineSecurityHeaders(): SecurityHeader[] {
  return [
    {
      key: "Strict-Transport-Security",
      value: "max-age=31536000; includeSubDomains",
    },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "X-Frame-Options", value: "SAMEORIGIN" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  ];
}
