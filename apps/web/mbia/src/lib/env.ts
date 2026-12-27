import { readPublicEnv } from "@barrelsgd/ui/lib/public-env";
import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";

// Static export. Each public value is read from /runtime-env.js when the page has
// it (the container writes it from its environment; the Pages build writes it from
// its variables), and falls back to the value Next.js inlined when the site was
// built (literal process.env reads).
export const env = createEnv({
  client: {
    NEXT_PUBLIC_SITE_URL: z
      .string()
      .url()
      .optional()
      .default("http://localhost:3005"),
    // FastAPI origin for the flight board and the contact form. Chosen at build time by next.config.ts.
    NEXT_PUBLIC_API_URL: z
      .string()
      .url()
      .optional()
      .default("http://localhost:8000"),
    // Cloudflare Turnstile public site key. Unset: no widget, no token sent.
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: z.string().optional().default(""),
    NEXT_PUBLIC_SENTRY_DSN: z.string().optional(),
    NEXT_PUBLIC_SENTRY_ENVIRONMENT: z
      .string()
      .optional()
      .default("development"),
  },
  runtimeEnv: {
    NEXT_PUBLIC_SITE_URL:
      readPublicEnv("NEXT_PUBLIC_SITE_URL") ?? process.env.NEXT_PUBLIC_SITE_URL,
    NEXT_PUBLIC_API_URL:
      readPublicEnv("NEXT_PUBLIC_API_URL") ?? process.env.NEXT_PUBLIC_API_URL,
    NEXT_PUBLIC_TURNSTILE_SITE_KEY:
      readPublicEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY") ??
      process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY,
    NEXT_PUBLIC_SENTRY_DSN:
      readPublicEnv("NEXT_PUBLIC_SENTRY_DSN") ??
      process.env.NEXT_PUBLIC_SENTRY_DSN,
    NEXT_PUBLIC_SENTRY_ENVIRONMENT:
      readPublicEnv("NEXT_PUBLIC_SENTRY_ENVIRONMENT") ??
      process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT,
  },
  skipValidation: process.env.SKIP_ENV_VALIDATION === "true",
});

/** Cloudflare Pages names the branch it builds. Every branch but main is a draft; any other build has no branch here. */
export const isDraftBranch = (branch: string | undefined) =>
  Boolean(branch) && branch !== "main";

/** Read when the site is built, in server components only. */
export const IS_DRAFT_SITE = isDraftBranch(process.env.CF_PAGES_BRANCH);
