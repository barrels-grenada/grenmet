import { readPublicEnv } from "@barrelsgd/ui/lib/public-env";
import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";
import { usableCapDeskUrl } from "@/lib/cap-desk-paths";

export const env = createEnv({
  server: {
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),
    RESEND_API_KEY: z.string().min(1),
    AUTH_APP_URL: z.string().url().optional().default("http://localhost:3000"),
    AUTH_API_URL: z.string().url().optional().default("http://localhost:8000"),
    AUTH_API_V1_STR: z.string().optional().default("/api/v1"),
    // Host-only session (ADR-0017). FastAPI's cookie routes read the same
    // name (BROWSER_SESSION_COOKIE_NAME), so change both together.
    ADMIN_SESSION_COOKIE_NAME: z.string().optional().default("admin_session"),
    // Redeems single sign-on codes from auth.barrels.gd.
    GAA_ADMIN_SSO_CLIENT_SECRET: z.string().min(32).optional(),
    // CAP alert API base URL (falls back to AUTH_API_URL when unset).
    CAP_API_URL: z.string().url().optional(),
    // The CAP warning desk (apps/web/cap /desk): the only place warnings are
    // issued. The retired /cap pages redirect here (#2277).
    CAP_DESK_URL: z
      .string()
      .url()
      .optional()
      .default("http://localhost:3010/desk"),
    // Barrels HR (apps/web/hr, hr.barrels.gd). When set, the HR dashboard links
    // to it ("Open the new HR site"); unset keeps the portal as it was (#2273).
    HR_APP_URL: z.string().url().optional(),
    // Operations, where Bus, Janitor and SalesBus move to (`lib/services-moved.ts`).
    // When unset, they stay here.
    OPS_APP_URL: z.string().url().optional(),
    // Janitor app origin; area QR labels link to `${JANITOR_APP_URL}/a/<signed value>`.
    // When unset, only the app's own scanner can read a label (the page says so).
    JANITOR_APP_URL: z.string().url().optional(),
    // Shared with the API's TRUSTED_WEB_SECRET. Set only on the Cloudflare
    // Worker (it reaches the API from shared Cloudflare addresses, so the API
    // needs the visitor's address to rate-limit the sign-in hand-off per
    // visitor). Unset: no visitor address is forwarded, as on Docker.
    TRUSTED_WEB_SECRET: z.preprocess(
      (value) => value || undefined,
      z.string().min(32).optional()
    ),
    // Trusted proxies in front of this server that append to x-forwarded-for.
    VISITOR_IP_PROXY_HOPS: z.coerce.number().int().min(1).max(5).default(1),
  },
  client: {
    NEXT_PUBLIC_WXWATCH_OBJECT_STORAGE: z
      .enum(["true", "false"])
      .default("false"),
    NEXT_PUBLIC_API_URL: z.string().optional().default(""),
    NEXT_PUBLIC_SENTRY_DSN: z.string().optional(),
    NEXT_PUBLIC_SENTRY_ENVIRONMENT: z
      .string()
      .optional()
      .default("development"),
    NEXT_PUBLIC_POSTHOG_KEY: z.string().optional().default(""),
    NEXT_PUBLIC_POSTHOG_HOST: z
      .string()
      .optional()
      .default("https://us.i.posthog.com"),
  },
  runtimeEnv: {
    NODE_ENV: process.env.NODE_ENV,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    AUTH_APP_URL: process.env.AUTH_APP_URL,
    AUTH_API_URL: process.env.AUTH_API_URL,
    AUTH_API_V1_STR: process.env.AUTH_API_V1_STR,
    ADMIN_SESSION_COOKIE_NAME: process.env.ADMIN_SESSION_COOKIE_NAME,
    GAA_ADMIN_SSO_CLIENT_SECRET: process.env.GAA_ADMIN_SSO_CLIENT_SECRET,
    CAP_API_URL: process.env.CAP_API_URL,
    CAP_DESK_URL: process.env.CAP_DESK_URL,
    HR_APP_URL: process.env.HR_APP_URL,
    OPS_APP_URL: process.env.OPS_APP_URL,
    JANITOR_APP_URL: process.env.JANITOR_APP_URL,
    TRUSTED_WEB_SECRET: process.env.TRUSTED_WEB_SECRET,
    VISITOR_IP_PROXY_HOPS: process.env.VISITOR_IP_PROXY_HOPS,
    NEXT_PUBLIC_WXWATCH_OBJECT_STORAGE:
      process.env.NEXT_PUBLIC_WXWATCH_OBJECT_STORAGE,
    NEXT_PUBLIC_API_URL: readPublicEnv("NEXT_PUBLIC_API_URL") ?? "",
    NEXT_PUBLIC_SENTRY_DSN: readPublicEnv("NEXT_PUBLIC_SENTRY_DSN"),
    NEXT_PUBLIC_SENTRY_ENVIRONMENT: readPublicEnv(
      "NEXT_PUBLIC_SENTRY_ENVIRONMENT"
    ),
    NEXT_PUBLIC_POSTHOG_KEY: process.env.NEXT_PUBLIC_POSTHOG_KEY,
    NEXT_PUBLIC_POSTHOG_HOST: process.env.NEXT_PUBLIC_POSTHOG_HOST,
  },
});

/** Where the retired /cap pages and every CAP link in this portal point. */
export function getCapDeskUrl(): string | undefined {
  return usableCapDeskUrl(env.CAP_DESK_URL, env.NODE_ENV);
}
