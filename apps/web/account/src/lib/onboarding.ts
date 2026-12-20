import type { AccountProfilePublic } from "@barrelsgd/api-client";
import type { Route } from "next";
import type { UsernameState } from "@/lib/profile-checklist";
import { isChecklistComplete, profileChecklist } from "@/lib/profile-checklist";

/** The steps of the first-sign-in profile flow (#3427), in order. */
export const ONBOARDING_STEPS = [
  "name",
  "preferred",
  "phone",
  "address",
  "dob",
  "photo",
  "preferences",
] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

/**
 * Set on this device when the person skips or finishes the flow, so home stops
 * sending them back to it. It holds no personal data. The flow is also never
 * offered again once the name is filled in, which the API stores, so a second
 * device only ever asks while the profile is still new.
 */
export const ONBOARDING_COOKIE = "account_onboarding_done";
export const ONBOARDING_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

/**
 * Attributes of the cookie: host-only, HttpOnly, Secure in production. The
 * `__Host-` prefix is not used: it requires Secure, which breaks the http dev
 * host, and the session cookie (`ACCOUNT_SESSION_COOKIE_NAME`) is plain too.
 */
export function onboardingCookieOptions(production: boolean) {
  return {
    httpOnly: true,
    maxAge: ONBOARDING_COOKIE_MAX_AGE,
    path: "/",
    sameSite: "lax" as const,
    secure: production,
  };
}

/** The stored address as the form's four fields; empty strings when none. */
export function addressValues(profile: AccountProfilePublic) {
  return {
    line_1: profile.address?.line_1 ?? "",
    line_2: profile.address?.line_2 ?? "",
    parish: profile.address?.parish ?? "",
    town: profile.address?.town ?? "",
  };
}

export const ONBOARDING_PATH = "/welcome";

export function onboardingHref(step: OnboardingStep): Route {
  return `${ONBOARDING_PATH}?step=${step}` as Route;
}

/** An unknown or missing `?step=` is null; never trusted as a path. */
export function parseStep(
  value: string | string[] | undefined
): OnboardingStep | null {
  if (typeof value !== "string") return null;
  return ONBOARDING_STEPS.find((step) => step === value) ?? null;
}

/** The step after this one, or null after the last. */
export function nextStep(step: OnboardingStep): OnboardingStep | null {
  return ONBOARDING_STEPS[ONBOARDING_STEPS.indexOf(step) + 1] ?? null;
}

/** First step whose field is still empty; the preferences step when all are filled. */
export function firstOpenStep(
  profile: AccountProfilePublic,
  hasPhoto: boolean | null
): OnboardingStep {
  if (profile.name_is_placeholder) return "name";
  if (!profile.phone) return "phone";
  if (!profile.address) return "address";
  if (!(profile.date_of_birth || profile.date_of_birth_ever_set)) return "dob";
  if (hasPhoto !== true) return "photo";
  return "preferences";
}

/**
 * Whole-number share of the profile rows that are done (the rows of
 * "Finish your profile"), for "Profile 40% complete". A photo that could not
 * be checked is not counted.
 */
export function profilePercent(
  profile: AccountProfilePublic,
  hasPhoto: boolean | null,
  usernameState?: UsernameState | null
): number {
  const items = profileChecklist(profile, hasPhoto, usernameState);
  if (isChecklistComplete(items)) return 100;
  const done = items.filter((item) => item.done).length;
  return Math.round((done / items.length) * 100);
}

/**
 * A brand-new account is one whose name is still the sign-up stand-in. Home
 * sends it to the flow until it skips or finishes: the skip is stored on the
 * account (every device), with the device cookie as a fallback.
 */
export function shouldStartOnboarding(
  profile: AccountProfilePublic,
  dismissed: boolean
): boolean {
  return (
    profile.name_is_placeholder && !dismissed && !profile.onboarding_skipped
  );
}

export const STEP_COPY: Readonly<
  Record<OnboardingStep, { purpose: string; title: string }>
> = {
  preferred: {
    purpose:
      "Optional. What we call you when we greet you in your account. Only you see it; businesses see your name.",
    title: "What should we call you day to day?",
  },
  name: {
    purpose:
      "Used on your bookings, receipts and tickets. Businesses you book with see it; nobody else does.",
    title: "What should we call you?",
  },
  phone: {
    purpose:
      "Used only so a business can reach you about a booking you made. It is not shared without your say-so.",
    title: "Add a phone number",
  },
  address: {
    purpose:
      "Optional. Used for deliveries and for businesses you book or buy from, only when you ask them to. Never shared without your say-so.",
    title: "Add your address",
  },
  dob: {
    purpose:
      "Optional. Accounts with no date of birth, or under 13, get safer settings by default. It is never shown to businesses.",
    title: "Add your date of birth",
  },
  photo: {
    purpose:
      "Shown to people who share an organisation with you, and next to your name in your account.",
    title: "Add a photo",
  },
  preferences: {
    purpose:
      "Choose which messages reach you by bell and by email. Urgent safety messages always do.",
    title: "How should we contact you?",
  },
};
