import { getSafeLocalReturnTo } from "@barrelsgd/auth/server";
import { SignInNotFinished } from "@barrelsgd/ui/components/sign-in-not-finished";
import {
  MAIN_CONTENT_ID,
  SkipLink,
} from "@barrelsgd/ui/components/ui/skip-link";
import type { Metadata, Route } from "next";
import { redirect } from "next/navigation";
import { ALERTS_URL } from "@/lib/weather-links";

export const metadata: Metadata = {
  title: "Sign in",
  description: "Sign in to GMS Pro with your Barrels account.",
};

export const dynamic = "force-dynamic";

interface SignInPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function first(value: string | string[] | undefined): string | null {
  const item = Array.isArray(value) ? value[0] : value;
  return item?.trim() || null;
}

/**
 * Single sign-on (ADR-0017): /auth/start hands off to auth.barrels.gd. A failed
 * hand-off lands back here with `sign_in=expired`; redirecting again would
 * loop, so say what happened and let the person retry.
 */
export default async function SignIn({ searchParams }: SignInPageProps) {
  const params = await searchParams;
  const returnTo = getSafeLocalReturnTo(first(params.returnTo)) ?? "/";
  const start = `/auth/start?${new URLSearchParams({ returnTo })}`;

  if (first(params.sign_in) !== "expired") redirect(start as Route);

  return (
    <>
      <SkipLink />
      <main
        className="flex min-h-dvh flex-col justify-center p-6"
        id={MAIN_CONTENT_ID}
      >
        <SignInNotFinished
          app="GMS Pro"
          help="Contact the Grenada Meteorological Service if it keeps happening."
          retryHref={start}
        >
          <a
            className="inline-flex min-h-11 items-center text-sm underline underline-offset-4"
            href={ALERTS_URL}
          >
            Read warnings without signing in
          </a>
        </SignInNotFinished>
      </main>
    </>
  );
}
