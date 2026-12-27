import type { Metadata } from "next";
import Link from "next/link";
import { AccountPage } from "@/components/account-page";
import { FactsList } from "@/components/facts-list";
import { textLinkClass } from "@/components/form-styles";
import { ReauthNotice } from "@/components/reauth-notice";
import { KEPT, REMOVED } from "@/lib/delete-account";
import { requireSession } from "@/lib/session";
import { DeleteAccountForm } from "./delete-account-form";

export const metadata: Metadata = { title: "Delete my account" };
export const dynamic = "force-dynamic";

/**
 * Delete my account (#2272): what goes, what stays, then the typed
 * confirmation. The API anonymises the account (ADR-0058 section 7) and
 * refuses while the person is still employed or is a superuser (its reason is
 * shown as written), and asks for a sign-in from the last 10 minutes.
 */
export default async function DeleteAccountPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { email, userId } = await requireSession("/delete-account");
  const { notice } = await searchParams;
  return (
    <AccountPage
      current="home"
      description="Deleting your account closes it for good and signs you out everywhere. For your safety, it needs a sign-in from the last 10 minutes."
      title="Delete my account"
    >
      <ReauthNotice value={notice} />
      <FactsList heading="What is removed" items={REMOVED} />
      <FactsList heading="What is kept" items={KEPT} />
      <p className="text-muted-foreground text-sm">
        If you work for an organisation on Barrels, ask its HR team to end your
        employment first: an account cannot be deleted while employment is live.
        Only want fewer emails?{" "}
        <Link className={textLinkClass} href="/notifications">
          Change your notification preferences
        </Link>{" "}
        instead.
      </p>
      <p className="text-muted-foreground text-sm">
        Want a copy first?{" "}
        <Link className={textLinkClass} href="/your-data">
          Download your data
        </Link>
        .
      </p>
      <DeleteAccountForm account={userId} email={email} key={userId} />
    </AccountPage>
  );
}
