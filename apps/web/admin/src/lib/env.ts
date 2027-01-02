import { readPublicEnv } from "@barrelsgd/ui/lib/public-env";
import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";

export const env = createEnv({
  server: {
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),
    AUTH_API_URL: z.string().url().optional().default("http://localhost:8000"),
    AUTH_API_V1_STR: z.string().optional().default("/api/v1"),
    // Sign in with the Barrels account (ADR-0017): host-only cookie, and the
    // secret that redeems single sign-on codes (unset switches sign-in off).
    AUTH_APP_URL: z.string().url().optional().default("http://localhost:3000"),
    BARRELS_ADMIN_SESSION_COOKIE_NAME: z
      .string()
      .optional()
      .default("barrels_admin_session"),
    // Public URL of the Bookings site; listing review links each business to
    // `<BOOKINGS_APP_URL>/<business slug>` (docs/env.md).
    BOOKINGS_APP_URL: z
      .string()
      .url()
      .optional()
      .default("http://localhost:3015"),
    // Barrels HR, where further HR roles are given (docs/env.md).
    HR_APP_URL: z.string().url().optional().default("http://localhost:3016"),
    // Shared with the API's TRUSTED_WEB_SECRET. Set only on the Cloudflare
    // Worker (a Worker reaches the API from shared Cloudflare addresses, so the
    // API needs the visitor's address to rate-limit the sign-in hand-off per
    // visitor). Unset: no visitor address is forwarded, as on Docker.
    TRUSTED_WEB_SECRET: z.string().min(32).optional(),
    // Trusted proxies in front of this server that append to x-forwarded-for.
    VISITOR_IP_PROXY_HOPS: z.coerce.number().int().min(1).max(5).default(1),
    // Deployment passes "" when the secret isn't set: treat that as off.
    BARRELS_ADMIN_SSO_CLIENT_SECRET: z.preprocess(
      (value) => value || undefined,
      z.string().min(32).optional()
    ),
  },
  client: {
    NEXT_PUBLIC_SENTRY_DSN: z.string().optional(),
    NEXT_PUBLIC_SENTRY_ENVIRONMENT: z
      .string()
      .optional()
      .default("development"),
    NEXT_PUBLIC_RELEASE: z.string().optional().default(""),
  },
  runtimeEnv: {
    NODE_ENV: process.env.NODE_ENV,
    AUTH_API_URL: process.env.AUTH_API_URL,
    AUTH_API_V1_STR: process.env.AUTH_API_V1_STR,
    AUTH_APP_URL: process.env.AUTH_APP_URL,
    BARRELS_ADMIN_SESSION_COOKIE_NAME:
      process.env.BARRELS_ADMIN_SESSION_COOKIE_NAME,
    BOOKINGS_APP_URL: process.env.BOOKINGS_APP_URL,
    HR_APP_URL: process.env.HR_APP_URL,
    BARRELS_ADMIN_SSO_CLIENT_SECRET:
      process.env.BARRELS_ADMIN_SSO_CLIENT_SECRET,
    TRUSTED_WEB_SECRET: process.env.TRUSTED_WEB_SECRET,
    VISITOR_IP_PROXY_HOPS: process.env.VISITOR_IP_PROXY_HOPS,
    NEXT_PUBLIC_SENTRY_DSN: readPublicEnv("NEXT_PUBLIC_SENTRY_DSN"),
    NEXT_PUBLIC_SENTRY_ENVIRONMENT: readPublicEnv(
      "NEXT_PUBLIC_SENTRY_ENVIRONMENT"
    ),
    NEXT_PUBLIC_RELEASE: readPublicEnv("NEXT_PUBLIC_RELEASE"),
  },
  // A name without a value, as in a copied example file, counts as not set.
  emptyStringAsUndefined: true,
  skipValidation: process.env.SKIP_ENV_VALIDATION === "true",
});
