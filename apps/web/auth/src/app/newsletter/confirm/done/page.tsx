import type { Metadata } from "next";
import { AuthHeading, AuthShell } from "@/components/auth-shell";
import { primaryButtonClass } from "@/components/form-styles";
import { readQueryParam } from "@/lib/return-to";

export const metadata: Metadata = {
  robots: { follow: false, index: false },
  title: "Subscribed — Barrels",
};
export const dynamic = "force-dynamic";

/** After the Confirm button. Creating an account is the ordinary front door. */
export default async function NewsletterDonePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const email = readQueryParam(params.email) ?? "";
  return (
    <AuthShell>
      <AuthHeading title="You're subscribed">
        You'll get the Barrels newsletter{email ? ` at ${email}` : ""}.
      </AuthHeading>
      <form action="/code" className="space-y-5" method="get">
        {email ? <input name="email" type="hidden" value={email} /> : null}
        <button className={primaryButtonClass} type="submit">
          Create your Barrels account
        </button>
      </form>
    </AuthShell>
  );
}
