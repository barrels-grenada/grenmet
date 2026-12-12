import type { Metadata, Route } from "next";
import { unstable_noStore as noStore } from "next/cache";
import { redirect } from "next/navigation";
import { AuthHeading, AuthShell } from "@/components/auth-shell";
import { readQueryParam } from "@/lib/return-to";
import { readSessionCookie } from "@/lib/session";
import { SecondStepForm } from "./second-step-form";
import { localReturnTo } from "./second-step-state";

export const metadata: Metadata = {
  title: "Confirm your two-step sign-in — Barrels",
};

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * The second step for staff whose second factor is a passkey (ADR-0082 decision 6).
 * The app handoff (`/continue`) sends them here when their account session has not
 * passed two-step; they pass it, then go back to the handoff.
 */
export default async function SecondStepPage({ searchParams }: PageProps) {
  noStore();
  const params = await searchParams;
  const returnTo = localReturnTo(readQueryParam(params.returnTo));
  if (!(await readSessionCookie())) {
    redirect(
      `/?${new URLSearchParams({ returnTo: `/second-step?${new URLSearchParams({ returnTo })}` })}` as Route
    );
  }
  return (
    <AuthShell>
      <AuthHeading title="Confirm your two-step sign-in">
        Use your passkey to finish signing in. If you lost it, use a saved
        recovery code.
      </AuthHeading>
      <SecondStepForm returnTo={returnTo} />
    </AuthShell>
  );
}
