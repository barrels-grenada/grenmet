import { readPublicEnv } from "@barrelsgd/ui/lib/public-env";
import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";
import { accountAppUrlSchema } from "@/lib/account-app-url";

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
    BOOKINGS_SESSION_COOKIE_NAME: z
      .string()
      .optional()
      .default("bookings_session"),
    // The Barrels account app (account.barrels.gd, ADR-0057): the account menu
    // links there. Read on the server only; the menu gets the URL as a prop.
    ACCOUNT_APP_URL: accountAppUrlSchema
      .optional()
      .default("http://localhost:3018"),
    // Deployment passes "" when the secret isn't set: treat that as off.
    BOOKINGS_SSO_CLIENT_SECRET: z.preprocess(
      (value) => value || undefined,
      z.string().min(32).optional()
    ),
    // How many reverse proxies in front of this server append to
    // x-forwarded-for. 1 (default): the right-most entry is the visitor, as
    // written by a Traefik that does not trust its peer. Behind Cloudflare and a
    // Traefik that trusts it, set 2. Never count from the left: that entry is
    // visitor-controlled.
    VISITOR_IP_PROXY_HOPS: z.coerce.number().int().min(1).max(5).default(1),
    // Shared with the API TRUSTED_WEB_SECRET: lets the API rate-limit each
    // visitor separately. Unset: every visitor shares this server bucket.
    TRUSTED_WEB_SECRET: z.preprocess(
      (value) => value || undefined,
      z.string().min(32).optional()
    ),
  },
  client: {
    // Cloudflare Turnstile public site key for the booking form. Empty: no widget.
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: z.string().optional().default(""),
    // This app's own public address (the deploy sets https://bookings.<domain>).
    // Used to tell auth where to return a new account to (`lib/sign-in-links.ts`).
    // Unset: the sign-up link carries no return target.
    NEXT_PUBLIC_SITE_URL: z.preprocess(
      (value) => value || undefined,
      z.string().url().optional()
    ),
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
    BOOKINGS_SESSION_COOKIE_NAME: process.env.BOOKINGS_SESSION_COOKIE_NAME,
    ACCOUNT_APP_URL: process.env.ACCOUNT_APP_URL,
    BOOKINGS_SSO_CLIENT_SECRET: process.env.BOOKINGS_SSO_CLIENT_SECRET,
    VISITOR_IP_PROXY_HOPS: process.env.VISITOR_IP_PROXY_HOPS,
    TRUSTED_WEB_SECRET: process.env.TRUSTED_WEB_SECRET,
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: readPublicEnv(
      "NEXT_PUBLIC_TURNSTILE_SITE_KEY"
    ),
    NEXT_PUBLIC_SITE_URL: readPublicEnv("NEXT_PUBLIC_SITE_URL"),
    NEXT_PUBLIC_SENTRY_DSN: readPublicEnv("NEXT_PUBLIC_SENTRY_DSN"),
    NEXT_PUBLIC_SENTRY_ENVIRONMENT: readPublicEnv(
      "NEXT_PUBLIC_SENTRY_ENVIRONMENT"
    ),
    NEXT_PUBLIC_RELEASE: readPublicEnv("NEXT_PUBLIC_RELEASE"),
  },
  emptyStringAsUndefined: true,
  skipValidation: process.env.SKIP_ENV_VALIDATION === "true",
});
