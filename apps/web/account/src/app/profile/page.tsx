import type {
  AccountProfilePublic,
  ProfileImagePublic,
  UserPublic,
} from "@barrelsgd/api-client";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { AccountPage } from "@/components/account-page";
import { textLinkClass } from "@/components/form-styles";
import { ProfilePhotoPanel } from "@/components/profile-photo/profile-photo-panel";
import { SettingsRow, SettingsSection } from "@/components/settings-rows";
import { StaffAccess } from "@/components/staff-access";
import { getMyProfile } from "@/lib/account-profile-api";
import {
  PERSONAL_INFO_HREF,
  PROFILE_PHOTO_ANCHOR,
} from "@/lib/account-sections";
import { getMyUser } from "@/lib/account-user-api";
import { getMyUsernameStatus } from "@/lib/account-username-api";
import { formatDate } from "@/lib/format-date";
import type { UsernameState } from "@/lib/profile-checklist";
import { fullName } from "@/lib/profile-checklist";
import { formatAddress, SAVED_NOTICES } from "@/lib/profile-form";
import { getMyProfilePhotoOnce } from "@/lib/profile-photo-api";
import { reportError } from "@/lib/report-error";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Personal info" };

const NOT_LOADED = "Could not be loaded just now.";
const NOT_SET = "Not set";

interface PersonalInfoPageProps {
  searchParams?: Promise<{ saved?: string | string[] }>;
}

/** The fixed sentence for `?saved=`; anything else shows nothing. */
function savedNotice(saved: string | string[] | undefined): string | null {
  if (typeof saved !== "string" || !Object.hasOwn(SAVED_NOTICES, saved)) {
    return null;
  }
  return SAVED_NOTICES[saved] ?? null;
}

interface PersonalInfoReads {
  photo: ProfileImagePublic | null;
  photoUnavailable: boolean;
  profile: AccountProfilePublic | null;
  user: UserPublic | null;
  usernameState: UsernameState | null;
}

/**
 * Each read stands on its own: one that cannot be read is reported and its rows
 * say so; the rest of the page still works.
 */
async function readPersonalInfo(
  accessToken: string
): Promise<PersonalInfoReads> {
  const [profileRead, photoRead, userRead, usernameRead] =
    await Promise.allSettled([
      getMyProfile(accessToken),
      getMyProfilePhotoOnce(accessToken),
      getMyUser(accessToken),
      getMyUsernameStatus(accessToken),
    ]);

  if (profileRead.status === "rejected") {
    reportError(profileRead.reason, "account-personal-info-profile");
  }
  if (photoRead.status === "rejected") {
    reportError(photoRead.reason, "account-personal-info-photo");
  }
  if (userRead.status === "rejected") {
    reportError(userRead.reason, "account-personal-info-user");
  }
  if (usernameRead.status === "rejected") {
    reportError(usernameRead.reason, "account-personal-info-username");
  }

  return {
    photo: photoRead.status === "fulfilled" ? photoRead.value : null,
    photoUnavailable: photoRead.status === "rejected",
    profile: profileRead.status === "fulfilled" ? profileRead.value : null,
    user: userRead.status === "fulfilled" ? userRead.value : null,
    usernameState:
      usernameRead.status === "fulfilled" ? usernameRead.value.state : null,
  };
}

function EditLink({
  children,
  href,
}: {
  readonly children: string;
  readonly href: Route;
}) {
  return (
    <Link className={`${textLinkClass} text-primary underline`} href={href}>
      {children}
    </Link>
  );
}

/** What the name, phone and username rows say. A made-up name is never shown back. */
function rowValues(
  profile: AccountProfilePublic | null,
  user: UserPublic | null
): {
  name: string;
  nameMissing: boolean;
  address: string;
  dateOfBirth: string;
  phone: string;
  phoneMissing: boolean;
  username: string;
} {
  let name = NOT_LOADED;
  let phone = NOT_LOADED;
  let address = NOT_LOADED;
  let dateOfBirth = NOT_LOADED;
  let username = NOT_LOADED;
  if (profile) {
    name = profile.name_is_placeholder ? NOT_SET : fullName(profile);
    phone = profile.phone ?? NOT_SET;
    address = profile.address ? formatAddress(profile.address) : NOT_SET;
    // A date-only value is read in UTC so no time zone moves the day.
    dateOfBirth = profile.date_of_birth
      ? formatDate(profile.date_of_birth, "UTC")
      : NOT_SET;
  }
  if (user) username = user.username ? `@${user.username}` : NOT_SET;
  return {
    address,
    dateOfBirth,
    name,
    nameMissing: profile?.name_is_placeholder === true,
    phone,
    phoneMissing: profile !== null && !profile.phone,
    username,
  };
}

/**
 * The staff request, for an account still waiting for staff access. An approved
 * account sees nothing here: its name and username are changed on this page
 * like everyone else's (owner, 5 Dec 2026: everything personal is managed in
 * Account).
 */
function StaffBlock({ user }: { readonly user: UserPublic }) {
  if (!user.registration_pending) return null;
  return <StaffAccess requestedAt={user.staff_access_requested_at ?? null} />;
}

function DetailsSection({
  email,
  profile,
  user,
  usernameState,
  values,
}: {
  readonly email: string;
  readonly profile: AccountProfilePublic | null;
  readonly user: UserPublic | null;
  readonly usernameState: UsernameState | null;
  readonly values: ReturnType<typeof rowValues>;
}) {
  return (
    <SettingsSection title="Details">
      <SettingsRow
        action={
          <EditLink href="/profile/name">
            {values.nameMissing ? "Add your name" : "Edit name"}
          </EditLink>
        }
        description={values.name}
        title="Name"
      />
      <SettingsRow
        action={<EditLink href="/security">Change email</EditLink>}
        description={email}
        title="Email"
      />
      <SettingsRow
        action={
          <EditLink href="/profile/phone">
            {values.phoneMissing ? "Add a phone number" : "Change phone number"}
          </EditLink>
        }
        description={values.phone}
        title="Phone number"
      />
      <SettingsRow
        action={
          profile ? (
            <EditLink href="/profile/address">
              {profile.address ? "Change address" : "Add your address"}
            </EditLink>
          ) : null
        }
        description={values.address}
        title="Address"
      />
      <SettingsRow
        action={
          profile &&
          !(profile.date_of_birth_ever_set && !profile.date_of_birth) ? (
            <EditLink href="/profile/date-of-birth">
              {profile.date_of_birth
                ? "Change date of birth"
                : "Add your date of birth"}
            </EditLink>
          ) : null
        }
        description={values.dateOfBirth}
        title="Date of birth"
      />
      <SettingsRow
        action={
          usernameState && usernameState !== "locked" ? (
            <EditLink href="/profile/username">
              {usernameState === "first"
                ? "Choose your username"
                : "Change username"}
            </EditLink>
          ) : null
        }
        description={values.username}
        title="Username"
      />
      <SettingsRow
        description={
          user ? formatDate(user.created_at, "America/Grenada") : NOT_LOADED
        }
        title="Member since"
      />
    </SettingsSection>
  );
}

/**
 * "Personal info" (#2476): the profile photo, then one row each for the name,
 * email, phone number, username and member-since date, with the link that
 * changes it. The email is changed in Security. After a save in
 * `/profile/name` or `/profile/phone` the person lands here with `?saved=`.
 */
export default async function PersonalInfoPage({
  searchParams,
}: PersonalInfoPageProps = {}) {
  const session = await requireSession(PERSONAL_INFO_HREF);
  const notice = savedNotice((await searchParams)?.saved);
  const { photo, photoUnavailable, profile, user, usernameState } =
    await readPersonalInfo(session.accessToken);

  // A name the sign-up made up is not shown as the person's name.
  let name = session.name;
  if (profile) name = profile.name_is_placeholder ? null : fullName(profile);
  const values = rowValues(profile, user);

  return (
    <AccountPage
      current="profile"
      description="Your photo and the details Barrels and the businesses you book with know you by."
      title="Personal info"
    >
      {notice ? (
        <p className="text-sm font-medium" role="status">
          {notice}
        </p>
      ) : null}

      <section
        aria-labelledby="profile-photo-heading"
        className="scroll-mt-4 space-y-4"
        id={PROFILE_PHOTO_ANCHOR}
      >
        <h2 className="text-lg font-semibold" id="profile-photo-heading">
          Profile photo
        </h2>
        {photoUnavailable ? (
          <p className="text-muted-foreground text-sm" role="alert">
            We could not check your current photo just now. Refresh the page to
            try again.
          </p>
        ) : null}
        <ProfilePhotoPanel
          email={session.email}
          initialPhoto={photo}
          name={name}
        />
      </section>

      <div className="space-y-2">
        {profile && user ? null : (
          <p className="text-muted-foreground text-sm" role="alert">
            We could not load all of your details just now. Refresh the page to
            try again.
          </p>
        )}
        <DetailsSection
          email={session.email}
          profile={profile}
          user={user}
          usernameState={usernameState}
          values={values}
        />
      </div>

      {user ? <StaffBlock user={user} /> : null}
    </AccountPage>
  );
}
