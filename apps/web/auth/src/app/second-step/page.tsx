import type { Metadata, Route } from "next";
import { unstable_noStore as noStore } from "next/cache";
import { redirect } from "next/navigation";
import { AuthHeading, AuthShell } from "@/components/auth-shell";
import { accountOfReturn, returnForAccount } from "@/lib/return-for-account";
import { readQueryParam } from "@/lib/return-to";
import { signedInPerson, whoIsSigningInPath } from "@/lib/signed-in-person";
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
  // Unknown leaves the id empty, which the actions answer with the question.
  const person = await signedInPerson().catch(() => undefined);
  if (person === null) {
    redirect(
      `/?${new URLSearchParams({ returnTo: `/second-step?${new URLSearchParams({ returnTo })}` })}` as Route
    );
  }
  // This step, or the app it leads to, is for another account: ask who it is.
  const account = readQueryParam(params.account) ?? accountOfReturn(returnTo);
  if (person && account && account !== person.id) {
    redirect(whoIsSigningInPath(returnTo));
  }
  return (
    <AuthShell>
      <AuthHeading title="Confirm your two-step sign-in">
        Use your passkey to finish signing in. If you lost it, use a saved
        recovery code.
      </AuthHeading>
      <SecondStepForm
        account={person?.id ?? ""}
        returnTo={
          person
            ? (returnForAccount(returnTo as Route, person.id) ?? "/")
            : returnTo
        }
      />
    </AuthShell>
  );
}
