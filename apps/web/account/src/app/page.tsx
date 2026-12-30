import type {
  AccountProfilePublic,
  NewsletterStatus,
  ProfileImagePublic,
} from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { ShieldCheck } from "@barrelsgd/ui/lib/icons";
import { BARRELS_SUPPORT_HREF } from "@barrelsgd/ui/lib/support";
import { cookies } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AccountHero } from "@/components/account-hero";
import { AccountCards } from "@/components/account-home-cards";
import { AccountSearch } from "@/components/account-search";
import { AccountShell } from "@/components/account-shell";
import { LegacyHomeAnchor } from "@/components/legacy-home-anchor";
import { NewsletterSwitch } from "@/components/newsletter-switch";
import { PhoneSearch } from "@/components/phone-search";
import { ProfileChecklist } from "@/components/profile-checklist/profile-checklist";
import { getMyProfile } from "@/lib/account-profile-api";
import type { SecuritySummary } from "@/lib/account-sections";
import { accountGroups, PRIVACY_NOTE } from "@/lib/account-sections";
import { getMyUsernameStatus } from "@/lib/account-username-api";
import { authPageUrl } from "@/lib/auth-links";
import { getNewsletter } from "@/lib/newsletter-api";
import {
  ONBOARDING_COOKIE,
  ONBOARDING_PATH,
  shouldStartOnboarding,
} from "@/lib/onboarding";
import type { UsernameState } from "@/lib/profile-checklist";
import { fullName } from "@/lib/profile-checklist";
import { getMyProfilePhotoOnce } from "@/lib/profile-photo-api";
import { profilePhotoSrc } from "@/lib/profile-photo-src";
import { reportError } from "@/lib/report-error";
import { requireSession } from "@/lib/session";
import { loadSecurity } from "./security/actions";

export const dynamic = "force-dynamic";

const SHORTCUTS = [
  { href: "/security/password", label: "Password" },
  { href: "/security/sessions", label: "Your devices" },
  { href: "/security", label: "Two-step sign-in" },
  { href: "/bookings", label: "Bookings" },
  { href: "/rewards", label: "Rewards" },
] as const;

interface HomeReads {
  emailUnconfirmed: boolean;
  newsletter: NewsletterStatus | null;
  photo: ProfileImagePublic | null;
  photoUnavailable: boolean;
  profile: AccountProfilePublic | null;
  security: SecuritySummary | null;
  usernameState: UsernameState | null;
}

/**
 * Each read stands on its own: one that cannot be read is reported and does not
 * hide the rest. The address is shown as unconfirmed only when the API says so.
 */
async function readHome(accessToken: string): Promise<HomeReads> {
  const [profileRead, photoRead, securityRead, usernameRead, newsletterRead] =
    await Promise.allSettled([
      getMyProfile(accessToken),
      getMyProfilePhotoOnce(accessToken),
      loadSecurity(),
      getMyUsernameStatus(accessToken),
      getNewsletter(accessToken),
    ]);

  if (profileRead.status === "rejected") {
    reportError(profileRead.reason, "account-profile");
  }
  if (photoRead.status === "rejected") {
    reportError(photoRead.reason, "account-profile-photo");
  }
  if (securityRead.status === "rejected") {
    reportError(securityRead.reason, "account-notices");
  }
  if (usernameRead.status === "rejected") {
    reportError(usernameRead.reason, "account-username");
  }

  if (newsletterRead.status === "rejected") {
    reportError(newsletterRead.reason, "account-newsletter-read");
  }

  return {
    newsletter:
      newsletterRead.status === "fulfilled" ? newsletterRead.value : null,
    emailUnconfirmed:
      securityRead.status === "fulfilled" &&
      securityRead.value.email_verified === false,
    photo: photoRead.status === "fulfilled" ? photoRead.value : null,
    photoUnavailable: photoRead.status === "rejected",
    profile: profileRead.status === "fulfilled" ? profileRead.value : null,
    security:
      securityRead.status === "fulfilled"
        ? {
            passwordChangedAt: securityRead.value.password_changed_at ?? null,
            totpEnabled: securityRead.value.totp_enabled,
          }
        : null,
    usernameState:
      usernameRead.status === "fulfilled" ? usernameRead.value.state : null,
  };
}

/**
 * The signed-in person's account home (ADR-0057): who they are, the search,
 * the shortcuts and a card per section. Nothing is filled in here: the photo,
 * name, email, phone and details are on "Personal info" (`/profile`) and the
 * theme is on "Appearance" (#2476). The "Finish your profile" checklist shows
 * only while a step is left; a profile that cannot be read shows none.
 */
export default async function AccountHomePage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  const newsletterMessage =
    typeof query.newsletter === "string" ? query.newsletter : undefined;
  const session = await requireSession("/");
  const reads = await readHome(session.accessToken);
  const { profile, photo, photoUnavailable } = reads;

  // A new account lands on the first onboarding step once per device (#3427);
  // skipping sets a cookie and the flow never blocks sign-in or home.
  const dismissed = (await cookies()).get(ONBOARDING_COOKIE) !== undefined;
  if (profile && shouldStartOnboarding(profile, dismissed)) {
    redirect(ONBOARDING_PATH);
  }

  // A name the sign-up made up is not shown as the person's name.
  let name = session.name;
  if (profile) name = profile.name_is_placeholder ? null : fullName(profile);

  const photoSrc = photo ? profilePhotoSrc(photo.version) : null;

  return (
    <AccountShell
      account={session.userId}
      current="home"
      email={session.email}
      name={name}
      photoSrc={photoSrc}
    >
      <main
        className="mx-auto flex w-full max-w-3xl flex-col gap-8 py-2"
        id="main-content"
      >
        <LegacyHomeAnchor />
        <AccountHero
          email={session.email}
          name={profile?.preferred_name || name}
          photoSrc={photoSrc}
        />

        <div className="hidden flex-col items-center gap-5 lg:flex">
          <AccountSearch className="max-w-xl" />
          <ul className="flex flex-wrap justify-center gap-2">
            {SHORTCUTS.map((chip) => (
              <li key={chip.label}>
                <Link
                  className="border-border text-foreground hover:bg-muted focus-visible:ring-ring inline-flex min-h-11 items-center rounded-full border px-4 text-sm font-medium focus-visible:ring-2 focus-visible:outline-none"
                  href={chip.href}
                >
                  {chip.label}
                </Link>
              </li>
            ))}
          </ul>
          <p className="text-muted-foreground flex max-w-md items-start gap-2 text-center text-sm">
            <ShieldCheck
              aria-hidden="true"
              className="mt-0.5 size-4 shrink-0"
            />
            {PRIVACY_NOTE}
          </p>
        </div>

        {reads.emailUnconfirmed ? (
          <div
            className="border-border bg-muted text-foreground flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-3 text-sm"
            role="status"
          >
            <span>Confirm your email address to keep your account secure.</span>
            <a
              className="inline-flex min-h-11 items-center font-medium underline underline-offset-4 md:min-h-0"
              href={authPageUrl("/verify-email")}
            >
              Send a confirmation link
            </a>
          </div>
        ) : null}

        {profile ? (
          <ProfileChecklist
            hasPhoto={photoUnavailable ? null : photo !== null}
            profile={profile}
            usernameState={reads.usernameState}
          />
        ) : null}

        {reads.newsletter && !reads.emailUnconfirmed ? (
          <NewsletterSwitch
            account={session.userId}
            message={newsletterMessage}
            newsletter={reads.newsletter}
          />
        ) : null}

        <AccountCards groups={accountGroups(reads.security)} />

        <div className="flex gap-3 lg:hidden">
          <PhoneSearch />
          <Button
            className="h-12 flex-1 rounded-full"
            nativeButton={false}
            render={<a href={BARRELS_SUPPORT_HREF} />}
            variant="outline"
          >
            Get help
          </Button>
        </div>
        <p className="text-muted-foreground flex items-start gap-2 text-sm lg:hidden">
          <ShieldCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          {PRIVACY_NOTE}
        </p>
      </main>
    </AccountShell>
  );
}
