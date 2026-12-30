import { Button } from "@barrelsgd/ui/components/ui/button";
import type { Metadata } from "next";
import Link from "next/link";
import { loadSecurity } from "@/app/security/actions";
import { AccountPage } from "@/components/account-page";
import { PageAccountField } from "@/components/page-account";
import { AddressForm } from "@/components/profile-checklist/address-form";
import { DateOfBirthForm } from "@/components/profile-checklist/date-of-birth-form";
import { NameForm } from "@/components/profile-checklist/name-form";
import { PhoneForm } from "@/components/profile-checklist/phone-form";
import { PreferredNameForm } from "@/components/profile-checklist/preferred-name-form";
import { ProfilePhotoPanel } from "@/components/profile-photo/profile-photo-panel";
import { getMyProfile } from "@/lib/account-profile-api";
import { getMyUsernameStatus } from "@/lib/account-username-api";
import { getNewsletter } from "@/lib/newsletter-api";
import type { OnboardingStep } from "@/lib/onboarding";
import {
  addressValues,
  firstOpenStep,
  nextStep,
  ONBOARDING_STEPS,
  onboardingHref,
  parseStep,
  profilePercent,
  STEP_COPY,
} from "@/lib/onboarding";
import { fullName } from "@/lib/profile-checklist";
import { getMyProfilePhotoOnce } from "@/lib/profile-photo-api";
import { reportError } from "@/lib/report-error";
import { requireSession } from "@/lib/session";
import { finishOnboardingAction } from "./actions";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Set up your profile" };

const LINK =
  "inline-flex min-h-11 items-center rounded-md font-medium underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2";

interface WelcomePageProps {
  readonly searchParams: Promise<{ step?: string | string[] }>;
}

async function readPhoto(accessToken: string) {
  try {
    return { available: true, photo: await getMyProfilePhotoOnce(accessToken) };
  } catch (error) {
    reportError(error, "account-profile-photo");
    return { available: false, photo: null };
  }
}

async function readUsernameState(accessToken: string) {
  try {
    return (await getMyUsernameStatus(accessToken)).state;
  } catch (error) {
    reportError(error, "account-username");
    return null;
  }
}

/** Offered to a proven address that is not on the list; a failed read offers nothing. */
async function mayOfferNewsletter(accessToken: string): Promise<boolean> {
  try {
    const [security, newsletter] = await Promise.all([
      loadSecurity(),
      getNewsletter(accessToken),
    ]);
    return security.email_verified && newsletter.status !== "confirmed";
  } catch (error) {
    reportError(error, "account-newsletter-read");
    return false;
  }
}

function StepBody({
  address,
  dateOfBirth,
  dobLocked,
  email,
  hasName,
  name,
  offerNewsletter,
  phone,
  photo,
  preferredName,
  profileFirst,
  profileLast,
  step,
}: {
  readonly address: ReturnType<typeof addressValues>;
  readonly dateOfBirth: string;
  readonly dobLocked: boolean;
  readonly email: string;
  readonly hasName: boolean;
  readonly name: string | null;
  readonly offerNewsletter: boolean;
  readonly phone: string;
  readonly photo: Awaited<ReturnType<typeof readPhoto>>["photo"];
  readonly preferredName: string;
  readonly profileFirst: string;
  readonly profileLast: string;
  readonly step: OnboardingStep;
}) {
  if (step === "name") {
    return (
      <NameForm
        firstName={hasName ? profileFirst : ""}
        lastName={hasName ? profileLast : ""}
        offerNewsletter={offerNewsletter}
        onboarding
      />
    );
  }
  if (step === "preferred") {
    return <PreferredNameForm preferredName={preferredName} />;
  }
  if (step === "phone") return <PhoneForm onboarding phone={phone} />;
  if (step === "address") return <AddressForm address={address} onboarding />;
  if (step === "dob") {
    return (
      <DateOfBirthForm
        dateOfBirth={dateOfBirth}
        locked={dobLocked}
        onboarding
      />
    );
  }
  if (step === "photo") {
    return <ProfilePhotoPanel email={email} initialPhoto={photo} name={name} />;
  }
  return (
    <Link className={`${LINK} text-primary`} href="/notifications">
      Open notification preferences
    </Link>
  );
}

/**
 * Onboarding (#3427): a short, skippable series of steps that fill in the
 * profile after a quick sign-up. Each step uses the existing profile routes;
 * a step can be skipped with a plain link and the whole flow with one button,
 * both working before scripts load. The step comes from `?step=`, or is the
 * first one still empty, so the flow resumes on any device.
 */
export default async function WelcomePage({ searchParams }: WelcomePageProps) {
  const session = await requireSession("/welcome");
  const profile = await getMyProfile(session.accessToken);
  const { available, photo } = await readPhoto(session.accessToken);
  const hasPhoto = available ? photo !== null : null;
  const usernameState = await readUsernameState(session.accessToken);

  const params = await searchParams;
  const step = parseStep(params.step) ?? firstOpenStep(profile, hasPhoto);
  const copy = STEP_COPY[step];
  const following = nextStep(step);
  const number = ONBOARDING_STEPS.indexOf(step) + 1;
  const percent = profilePercent(profile, hasPhoto, usernameState);

  return (
    <AccountPage current="home" description={copy.purpose} title={copy.title}>
      <div className="flex max-w-sm flex-col gap-1">
        <p className="text-sm font-medium" id="onboarding-progress-label">
          Profile {percent}% complete
        </p>
        <progress
          aria-labelledby="onboarding-progress-label"
          className="accent-primary h-2 w-full"
          max={100}
          value={percent}
        />
        <p className="text-muted-foreground text-sm">
          Step {number} of {ONBOARDING_STEPS.length}
        </p>
      </div>

      <StepBody
        address={addressValues(profile)}
        dateOfBirth={profile.date_of_birth ?? ""}
        dobLocked={
          !profile.date_of_birth && profile.date_of_birth_ever_set === true
        }
        email={session.email}
        hasName={!profile.name_is_placeholder}
        name={profile.name_is_placeholder ? null : fullName(profile)}
        offerNewsletter={
          step === "name" && (await mayOfferNewsletter(session.accessToken))
        }
        phone={profile.phone ?? ""}
        photo={photo}
        preferredName={profile.preferred_name ?? ""}
        profileFirst={profile.first_name}
        profileLast={profile.last_name}
        step={step}
      />

      <div className="flex flex-wrap items-center gap-4">
        {following ? (
          <Link
            className={`${LINK} text-primary`}
            href={onboardingHref(following)}
          >
            {step === "photo" ? "Next" : "Skip this step"}
          </Link>
        ) : null}
        <form action={finishOnboardingAction}>
          <PageAccountField />
          <Button type="submit" variant={following ? "outline" : "default"}>
            {following ? "Skip setup, go to my account" : "Finish"}
          </Button>
        </form>
      </div>
    </AccountPage>
  );
}
