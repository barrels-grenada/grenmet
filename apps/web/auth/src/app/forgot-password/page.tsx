import type { Metadata } from "next";
import { AuthHeading, AuthShell } from "@/components/auth-shell";
import { ForgotPasswordForm } from "@/components/ForgotPasswordForm";
import { getSafeReturnTo, readQueryParam } from "@/lib/return-to";

export const metadata: Metadata = {
  title: "Forgot password — Barrels",
};

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function ForgotPasswordPage({ searchParams }: PageProps) {
  const params = await searchParams;
  const returnTo = getSafeReturnTo(readQueryParam(params.returnTo));
  return (
    <AuthShell>
      <AuthHeading title="Reset your password">
        Enter the email linked to your account. We'll send an email that says
        how to get back in.
      </AuthHeading>
      <ForgotPasswordForm returnTo={returnTo} />
    </AuthShell>
  );
}
