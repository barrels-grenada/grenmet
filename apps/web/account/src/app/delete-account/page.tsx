import type { Metadata } from "next";
import Link from "next/link";
import { AccountPage } from "@/components/account-page";
import { FactsList } from "@/components/facts-list";
import { textLinkClass } from "@/components/form-styles";
import { ReauthNotice } from "@/components/reauth-notice";
import { closingFacts, KEPT, REMOVED } from "@/lib/delete-account";
import { restoreDays } from "@/lib/deletion-terms";
import { requireSession } from "@/lib/session";
import { DeleteAccountForm } from "./delete-account-form";

export const metadata: Metadata = { title: "Delete my account" };
export const dynamic = "force-dynamic";

/**
 * Delete my account (#2272): what goes, what stays, then the typed
 * confirmation. The API closes the account and wipes it after the days it names
 * (#5140), or anonymises it at once (ADR-0058 section 7) when it names none. It
 * refuses while the person is still employed or is a superuser (its reason is
 * shown as written), and asks for a sign-in from the last 10 minutes.
 */
export default async function DeleteAccountPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { accessToken, email, userId } =
    await requireSession("/delete-account");
  const [{ notice }, days] = await Promise.all([
    searchParams,
    restoreDays(accessToken),
  ]);
  return (
    <AccountPage
      current="home"
      description={
        days > 0
          ? `Deleting your account closes it now and signs you out everywhere. You have ${days} days to change your mind. For your safety, it needs a sign-in from the last 10 minutes.`
          : "Deleting your account closes it for good and signs you out everywhere. For your safety, it needs a sign-in from the last 10 minutes."
      }
      title="Delete my account"
    >
      <ReauthNotice value={notice} />
      {days > 0 ? (
        <FactsList heading="What happens first" items={closingFacts(days)} />
      ) : null}
      <FactsList
        heading={
          days > 0 ? `What is removed after ${days} days` : "What is removed"
        }
        items={REMOVED}
      />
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
      <DeleteAccountForm
        account={userId}
        days={days}
        email={email}
        key={userId}
      />
    </AccountPage>
  );
}
