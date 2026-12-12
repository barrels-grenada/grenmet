import type { Metadata } from "next";
import { AccountPage } from "@/components/account-page";
import { DateOfBirthForm } from "@/components/profile-checklist/date-of-birth-form";
import { getMyProfile } from "@/lib/account-profile-api";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Date of birth" };

/**
 * The optional date-of-birth editor (#3425, ADR-0085). A profile that cannot be
 * read throws to the error page: an empty field would read as "remove my date".
 */
export default async function ProfileDateOfBirthPage() {
  const session = await requireSession("/profile/date-of-birth");
  const profile = await getMyProfile(session.accessToken);
  const dateOfBirth = profile.date_of_birth ?? "";

  return (
    <AccountPage
      current="profile"
      description="Optional. It sets safer defaults for younger accounts."
      title="Date of birth"
    >
      <DateOfBirthForm
        dateOfBirth={dateOfBirth}
        locked={!dateOfBirth && profile.date_of_birth_ever_set === true}
      />
    </AccountPage>
  );
}
