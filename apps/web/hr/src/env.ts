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
    // Sign in through auth.barrels.gd (ADR-0017). HR keeps its own host-only
    // cookie; the secret redeems single sign-on codes (unset switches sign-in
    // off). The API reads the same secret as HR_SSO_CLIENT_SECRET.
    AUTH_APP_URL: z.string().url().optional().default("http://localhost:3000"),
    // GMS Admin, where the advanced HR screens still live
    // (#2273). The Advanced page links there.
    GAA_ADMIN_APP_URL: z
      .string()
      .url()
      .optional()
      .default("http://localhost:3001"),
    HR_SESSION_COOKIE_NAME: z.string().optional().default("hr_session"),
    // Deployment passes "" when the secret isn't set: treat that as off.
    HR_SSO_CLIENT_SECRET: z.preprocess(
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
    GAA_ADMIN_APP_URL: process.env.GAA_ADMIN_APP_URL,
    HR_SESSION_COOKIE_NAME: process.env.HR_SESSION_COOKIE_NAME,
    HR_SSO_CLIENT_SECRET: process.env.HR_SSO_CLIENT_SECRET,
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
