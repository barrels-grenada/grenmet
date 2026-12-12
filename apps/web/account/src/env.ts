import { readPublicEnv } from "@barrelsgd/ui/lib/public-env";
import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";
import { isAcceptableAppUrl } from "@/lib/app-url";

export const env = createEnv({
  server: {
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),
    AUTH_API_URL: z.string().url().optional().default("http://localhost:8000"),
    AUTH_API_V1_STR: z.string().optional().default("/api/v1"),
    // Sign in through auth.barrels.gd (ADR-0017). The account app keeps its
    // own host-only cookie; the secret redeems single sign-on codes (unset
    // switches sign-in off).
    AUTH_APP_URL: z.string().url().optional().default("http://localhost:3000"),
    // This app's own public origin: the "Add a passkey" returnTo is built from
    // it, never from request headers (#3312).
    ACCOUNT_APP_URL: z
      .string()
      .url()
      .optional()
      .default("http://localhost:3018")
      .refine(
        (value) =>
          isAcceptableAppUrl(
            value,
            process.env.NODE_ENV,
            process.env.NEXT_PHASE
          ),
        "ACCOUNT_APP_URL must be a non-local https URL in production"
      ),
    ACCOUNT_SESSION_COOKIE_NAME: z
      .string()
      .optional()
      .default("account_session"),
    // Public URL of the bookings site; "My bookings" links each business to
    // `<BOOKINGS_APP_URL>/<business slug>` (docs/env.md).
    BOOKINGS_APP_URL: z
      .string()
      .url()
      .optional()
      .default("http://localhost:3015"),
    // Public URLs of the sibling apps, for links from the account pages. Unset
    // means no link is shown (docs/env.md).
    EVENTS_APP_URL: z.string().url().optional(),
    ADMIN_APP_URL: z.string().url().optional(),
    // Shared with the API's TRUSTED_WEB_SECRET. Set only on the Cloudflare
    // Worker (a Worker reaches the API from shared Cloudflare addresses, so the
    // API needs the visitor's address to rate-limit the sign-in hand-off per
    // visitor). Unset: no visitor address is forwarded, as on Docker.
    TRUSTED_WEB_SECRET: z.string().min(32).optional(),
    // Trusted proxies in front of this server that append to x-forwarded-for.
    VISITOR_IP_PROXY_HOPS: z.coerce.number().int().min(1).max(5).default(1),
    // Deployment passes "" when the secret isn't set: treat that as off.
    ACCOUNT_SSO_CLIENT_SECRET: z.preprocess(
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
    ACCOUNT_APP_URL: process.env.ACCOUNT_APP_URL,
    ACCOUNT_SESSION_COOKIE_NAME: process.env.ACCOUNT_SESSION_COOKIE_NAME,
    BOOKINGS_APP_URL: process.env.BOOKINGS_APP_URL,
    EVENTS_APP_URL: process.env.EVENTS_APP_URL,
    ADMIN_APP_URL: process.env.ADMIN_APP_URL,
    ACCOUNT_SSO_CLIENT_SECRET: process.env.ACCOUNT_SSO_CLIENT_SECRET,
    TRUSTED_WEB_SECRET: process.env.TRUSTED_WEB_SECRET,
    VISITOR_IP_PROXY_HOPS: process.env.VISITOR_IP_PROXY_HOPS,
    NEXT_PUBLIC_SENTRY_DSN: readPublicEnv("NEXT_PUBLIC_SENTRY_DSN"),
    NEXT_PUBLIC_SENTRY_ENVIRONMENT: readPublicEnv(
      "NEXT_PUBLIC_SENTRY_ENVIRONMENT"
    ),
    NEXT_PUBLIC_RELEASE: readPublicEnv("NEXT_PUBLIC_RELEASE"),
  },
  emptyStringAsUndefined: true,
  skipValidation: process.env.SKIP_ENV_VALIDATION === "true",
});
