import type { Metadata } from "next";
import { AccountPage } from "@/components/account-page";
import { AddressForm } from "@/components/profile-checklist/address-form";
import { getMyProfile } from "@/lib/account-profile-api";
import { addressValues } from "@/lib/onboarding";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Address" };

/**
 * The optional postal address editor (#3427). A profile that cannot be read
 * throws to the error page: an empty form would read as "remove my address".
 */
export default async function ProfileAddressPage() {
  const session = await requireSession("/profile/address");
  const profile = await getMyProfile(session.accessToken);

  return (
    <AccountPage
      current="profile"
      description="Optional. Your postal address in Grenada."
      title="Address"
    >
      <AddressForm address={addressValues(profile)} />
    </AccountPage>
  );
}
