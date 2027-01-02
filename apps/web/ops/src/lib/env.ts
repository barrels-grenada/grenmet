import { readPublicEnv } from "@barrelsgd/ui/lib/public-env";
import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";
import { PUBLIC_SITE } from "@/lib/public-warnings";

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
    // The weather site, for the page of each public warning.
    GMS_SITE_URL: z.string().url().optional().default(PUBLIC_SITE),
    // Janitor app origin; area QR labels link to `${JANITOR_APP_URL}/a/<signed value>`.
    // Unset, a label works only with the scanner inside that app.
    JANITOR_APP_URL: z.string().url().optional(),
    OPS_SESSION_COOKIE_NAME: z.string().optional().default("ops_session"),
    // Deployment passes "" when the secret isn't set: treat that as off.
    OPS_SSO_CLIENT_SECRET: z.preprocess(
      (value) => value || undefined,
      z.string().min(32).optional()
    ),
    // Shared with the API's TRUSTED_WEB_SECRET; unset forwards no visitor address.
    TRUSTED_WEB_SECRET: z.preprocess(
      (value) => value || undefined,
      z.string().min(32).optional()
    ),
    // Trusted proxies in front of this server that append to x-forwarded-for.
    VISITOR_IP_PROXY_HOPS: z.coerce.number().int().min(1).max(5).default(1),
  },
  client: {
    NEXT_PUBLIC_SENTRY_DSN: z.string().optional(),
    NEXT_PUBLIC_SENTRY_ENVIRONMENT: z
      .enum(["development", "staging", "production"])
      .optional(),
  },
  runtimeEnv: {
    NODE_ENV: process.env.NODE_ENV,
    NEXT_PUBLIC_SENTRY_DSN: readPublicEnv("NEXT_PUBLIC_SENTRY_DSN"),
    NEXT_PUBLIC_SENTRY_ENVIRONMENT: readPublicEnv(
      "NEXT_PUBLIC_SENTRY_ENVIRONMENT"
    ),
    AUTH_API_URL: process.env.AUTH_API_URL,
    AUTH_API_V1_STR: process.env.AUTH_API_V1_STR,
    AUTH_APP_URL: process.env.AUTH_APP_URL,
    GMS_SITE_URL: process.env.GMS_SITE_URL,
    JANITOR_APP_URL: process.env.JANITOR_APP_URL,
    OPS_SESSION_COOKIE_NAME: process.env.OPS_SESSION_COOKIE_NAME,
    OPS_SSO_CLIENT_SECRET: process.env.OPS_SSO_CLIENT_SECRET,
    TRUSTED_WEB_SECRET: process.env.TRUSTED_WEB_SECRET,
    VISITOR_IP_PROXY_HOPS: process.env.VISITOR_IP_PROXY_HOPS,
  },
  skipValidation: process.env.SKIP_ENV_VALIDATION === "true",
});
