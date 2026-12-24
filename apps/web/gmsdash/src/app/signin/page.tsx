import { getSafeLocalReturnTo } from "@barrelsgd/auth/server";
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
        className="mx-auto flex min-h-screen max-w-xl flex-col justify-center gap-4 p-6"
        id={MAIN_CONTENT_ID}
      >
        <h1 className="text-2xl font-semibold">Sign-in did not finish</h1>
        <p className="text-muted-foreground" role="alert">
          Your session may have ended or the sign-in link may have expired. Try
          again, or contact the Grenada Meteorological Service if it keeps
          happening.
        </p>
        <a
          className="hover:bg-muted w-fit rounded-md border px-3 py-1.5 text-sm"
          href={start}
        >
          Try again
        </a>
        <a className="text-sm underline underline-offset-4" href={ALERTS_URL}>
          Read warnings without signing in
        </a>
      </main>
    </>
  );
}
