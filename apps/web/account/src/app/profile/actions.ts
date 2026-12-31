"use server";

import { isAuthApiError } from "@barrelsgd/auth";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { updateMyProfile } from "@/lib/account-profile-api";
import { getMyUsernameStatus, setMyUsername } from "@/lib/account-username-api";
import { setNewsletter } from "@/lib/newsletter-api";
import { ACCOUNT_FIELD, accountRefusal } from "@/lib/page-account";
import type {
  AddressFormState,
  DateOfBirthFormState,
  NameFormState,
  PhoneFormState,
  PreferredNameFormState,
  UsernameFormState,
} from "@/lib/profile-form";
import {
  ADDRESS_FIELDS,
  apiFieldErrors,
  DOB_FIELDS,
  DOB_LATER_ONLY_CODE,
  DOB_REFUSED,
  isRateLimited,
  isSignedOut,
  NAME_FIELDS,
  PARISH_OPTIONS,
  PHONE_FIELDS,
  PHONE_HELP,
  PREFERRED_NAME_FIELDS,
  readField,
  SIGN_IN_AGAIN,
  TOO_MANY_CHANGES,
} from "@/lib/profile-form";
import { reportError } from "@/lib/report-error";
import type { AccountSession } from "@/lib/session";
import { requireSession } from "@/lib/session";

const NAME_LIMIT = 100;
const PHONE_LIMIT = 40;
const HAS_DIGIT = /\d/u;

/** The home page (heading, checklist) and "Personal info" both show the profile. */
function revalidateProfilePages(): void {
  revalidatePath("/");
  revalidatePath("/profile");
}

/** The page was opened for another account than the one this session is of. */
function pageRefusal(
  formData: FormData,
  session: AccountSession
): string | null {
  return accountRefusal(formData.get(ACCOUNT_FIELD), session.userId);
}

/** A one-word name is allowed: only the first name is required. */
function nameProblem(value: string, which: "first" | "last"): string | null {
  if (!value && which === "first") return "Enter your first name.";
  if (value.length > NAME_LIMIT) {
    return `Use ${NAME_LIMIT} characters or fewer.`;
  }
  return null;
}

/**
 * The newsletter box of the first-sign-in flow. An unticked box changes nothing (a
 * person may be on the list already), and a failure never keeps a name from being
 * saved: the switch is on the account home too.
 */
async function joinNewsletterIfAsked(
  accessToken: string,
  formData: FormData
): Promise<void> {
  if (!readField(formData, "onboarding")) return;
  if (readField(formData, "newsletter") !== "on") return;
  try {
    await setNewsletter(accessToken, true);
  } catch (error) {
    reportError(error, "account-newsletter");
  }
}

/**
 * Save the person's own first and last name. The API is the judge of the
 * values; this only refuses an empty or over-long field before calling it.
 * Nothing the person typed is reported.
 */
export async function saveNameAction(
  _previous: NameFormState,
  formData: FormData
): Promise<NameFormState> {
  const values = {
    first_name: readField(formData, "first_name"),
    last_name: readField(formData, "last_name"),
  };
  const first = nameProblem(values.first_name, "first");
  const last = nameProblem(values.last_name, "last");
  if (first || last) {
    return {
      fieldErrors: {
        ...(first ? { first_name: first } : {}),
        ...(last ? { last_name: last } : {}),
      },
      formError: null,
      values,
    };
  }

  const session = await requireSession("/profile/name");
  const wrongAccount = pageRefusal(formData, session);
  if (wrongAccount) return { fieldErrors: {}, formError: wrongAccount, values };
  try {
    await updateMyProfile(session.accessToken, values);
  } catch (error) {
    const fieldErrors = apiFieldErrors(error, NAME_FIELDS);
    if (Object.keys(fieldErrors).length > 0) {
      return { fieldErrors, formError: null, values };
    }
    if (isRateLimited(error)) {
      return { fieldErrors: {}, formError: TOO_MANY_CHANGES, values };
    }
    if (isSignedOut(error)) {
      return { fieldErrors: {}, formError: SIGN_IN_AGAIN, values };
    }
    reportError(error, "account-profile-name");
    return {
      fieldErrors: {},
      formError: "Your name could not be saved. Try again.",
      values,
    };
  }
  await joinNewsletterIfAsked(session.accessToken, formData);
  revalidateProfilePages();
  // Inside the first-sign-in flow (#3427) go on to the next step; the target is fixed.
  redirect(
    readField(formData, "onboarding")
      ? "/welcome?step=preferred"
      : "/profile?saved=name"
  );
}

/**
 * Save or remove the preferred name (what the account greets them by). Blank
 * removes it. Only the onboarding step posts here, so it goes on to the phone
 * step. The value is never reported.
 */
export async function savePreferredNameAction(
  _previous: PreferredNameFormState,
  formData: FormData
): Promise<PreferredNameFormState> {
  const values = { preferred_name: readField(formData, "preferred_name") };
  if (values.preferred_name.length > NAME_LIMIT) {
    return {
      fieldErrors: { preferred_name: `Use ${NAME_LIMIT} characters or fewer.` },
      formError: null,
      values,
    };
  }

  const session = await requireSession("/welcome?step=preferred");
  const wrongAccount = pageRefusal(formData, session);
  if (wrongAccount) return { fieldErrors: {}, formError: wrongAccount, values };
  try {
    await updateMyProfile(session.accessToken, {
      preferred_name: values.preferred_name || null,
    });
  } catch (error) {
    const fieldErrors = apiFieldErrors(error, PREFERRED_NAME_FIELDS);
    if (Object.keys(fieldErrors).length > 0) {
      return { fieldErrors, formError: null, values };
    }
    if (isRateLimited(error)) {
      return { fieldErrors: {}, formError: TOO_MANY_CHANGES, values };
    }
    if (isSignedOut(error)) {
      return { fieldErrors: {}, formError: SIGN_IN_AGAIN, values };
    }
    reportError(error, "account-profile-preferred-name");
    return {
      fieldErrors: {},
      formError: "That could not be saved. Try again.",
      values,
    };
  }
  revalidateProfilePages();
  redirect("/welcome?step=phone");
}

/**
 * Save or remove the person's own phone number. Blank removes it. The API
 * turns what was typed into the stored form and says what is wrong with it;
 * this only checks the basic shape. The number is never reported.
 */
export async function savePhoneAction(
  _previous: PhoneFormState,
  formData: FormData
): Promise<PhoneFormState> {
  const values = { phone: readField(formData, "phone") };
  if (
    values.phone &&
    (values.phone.length > PHONE_LIMIT || !HAS_DIGIT.test(values.phone))
  ) {
    return { fieldErrors: { phone: PHONE_HELP }, formError: null, values };
  }

  const session = await requireSession("/profile/phone");
  const wrongAccount = pageRefusal(formData, session);
  if (wrongAccount) return { fieldErrors: {}, formError: wrongAccount, values };
  try {
    await updateMyProfile(session.accessToken, {
      phone: values.phone || null,
    });
  } catch (error) {
    const fieldErrors = apiFieldErrors(error, PHONE_FIELDS);
    if (Object.keys(fieldErrors).length > 0) {
      return { fieldErrors, formError: null, values };
    }
    if (isRateLimited(error)) {
      return { fieldErrors: {}, formError: TOO_MANY_CHANGES, values };
    }
    if (isSignedOut(error)) {
      return { fieldErrors: {}, formError: SIGN_IN_AGAIN, values };
    }
    reportError(error, "account-profile-phone");
    return {
      fieldErrors: {},
      formError: "Your phone number could not be saved. Try again.",
      values,
    };
  }
  revalidateProfilePages();
  if (readField(formData, "onboarding")) redirect("/welcome?step=address");
  redirect(
    values.phone ? "/profile?saved=phone" : "/profile?saved=phone-removed"
  );
}

const LINE_LIMIT = 255;
const TOWN_LIMIT = 100;

function addressProblems(values: AddressFormState["values"]) {
  const problems: AddressFormState["fieldErrors"] = {};
  if (!values.line_1) problems.line_1 = "Enter the street and number.";
  else if (values.line_1.length > LINE_LIMIT) {
    problems.line_1 = `Use ${LINE_LIMIT} characters or fewer.`;
  }
  if (values.line_2.length > LINE_LIMIT) {
    problems.line_2 = `Use ${LINE_LIMIT} characters or fewer.`;
  }
  if (!values.town) problems.town = "Enter the town or village.";
  else if (values.town.length > TOWN_LIMIT) {
    problems.town = `Use ${TOWN_LIMIT} characters or fewer.`;
  }
  if (!PARISH_OPTIONS.some((option) => option.value === values.parish)) {
    problems.parish = "Choose the parish or island.";
  }
  return problems;
}

/**
 * Save or remove the person's own postal address in Grenada. The "remove"
 * button posts `intent=remove`. The API judges the values; what was typed is
 * never reported or logged. Inside the first-sign-in flow a save goes on to the
 * date of birth step (the target is fixed).
 */
export async function saveAddressAction(
  _previous: AddressFormState,
  formData: FormData
): Promise<AddressFormState> {
  const removing = readField(formData, "intent") === "remove";
  const values = {
    line_1: readField(formData, "line_1"),
    line_2: readField(formData, "line_2"),
    parish: readField(formData, "parish"),
    town: readField(formData, "town"),
  };
  const problems = removing ? {} : addressProblems(values);
  if (Object.keys(problems).length > 0) {
    return { fieldErrors: problems, formError: null, values };
  }

  const parish = PARISH_OPTIONS.find(
    (option) => option.value === values.parish
  )?.value;
  const session = await requireSession("/profile/address");
  const wrongAccount = pageRefusal(formData, session);
  if (wrongAccount) return { fieldErrors: {}, formError: wrongAccount, values };
  try {
    await updateMyProfile(session.accessToken, {
      address:
        removing || !parish
          ? null
          : {
              line_1: values.line_1,
              line_2: values.line_2 || null,
              parish,
              town: values.town,
            },
    });
  } catch (error) {
    const fieldErrors = apiFieldErrors(error, ADDRESS_FIELDS);
    if (Object.keys(fieldErrors).length > 0) {
      return { fieldErrors, formError: null, values };
    }
    if (isRateLimited(error)) {
      return { fieldErrors: {}, formError: TOO_MANY_CHANGES, values };
    }
    if (isSignedOut(error)) {
      return { fieldErrors: {}, formError: SIGN_IN_AGAIN, values };
    }
    reportError(error, "account-profile-address");
    return {
      fieldErrors: {},
      formError: "Your address could not be saved. Try again.",
      values,
    };
  }
  revalidateProfilePages();
  if (readField(formData, "onboarding")) redirect("/welcome?step=dob");
  redirect(
    removing ? "/profile?saved=address-removed" : "/profile?saved=address"
  );
}

const DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/u;

/**
 * Save or remove the person's own date of birth. The "remove" button posts
 * `intent=remove`. The API judges the date and the later-only rule (a 403 is
 * that rule, not a sign-out); the date is never reported or logged.
 */
export async function saveDateOfBirthAction(
  _previous: DateOfBirthFormState,
  formData: FormData
): Promise<DateOfBirthFormState> {
  const removing = readField(formData, "intent") === "remove";
  const values = {
    date_of_birth: removing ? "" : readField(formData, "date_of_birth"),
  };
  if (!(removing || DATE_SHAPE.test(values.date_of_birth))) {
    return {
      fieldErrors: { date_of_birth: "Enter a date of birth." },
      formError: null,
      values,
    };
  }

  const session = await requireSession("/profile/date-of-birth");
  const wrongAccount = pageRefusal(formData, session);
  if (wrongAccount) return { fieldErrors: {}, formError: wrongAccount, values };
  try {
    await updateMyProfile(session.accessToken, {
      date_of_birth: removing ? null : values.date_of_birth,
    });
  } catch (error) {
    const fieldErrors = apiFieldErrors(error, DOB_FIELDS);
    if (Object.keys(fieldErrors).length > 0) {
      return { fieldErrors, formError: null, values };
    }
    if (isAuthApiError(error) && error.code === DOB_LATER_ONLY_CODE) {
      return { fieldErrors: {}, formError: DOB_REFUSED, values };
    }
    if (isRateLimited(error)) {
      return { fieldErrors: {}, formError: TOO_MANY_CHANGES, values };
    }
    if (isSignedOut(error)) {
      return { fieldErrors: {}, formError: SIGN_IN_AGAIN, values };
    }
    reportError(error, "account-profile-date-of-birth");
    return {
      fieldErrors: {},
      formError: "Your date of birth could not be saved. Try again.",
      values,
    };
  }
  revalidateProfilePages();
  if (readField(formData, "onboarding")) redirect("/welcome?step=photo");
  redirect(
    removing
      ? "/profile?saved=date-of-birth-removed"
      : "/profile?saved=date-of-birth"
  );
}

const USERNAME_LIMIT = 64;
const USERNAME_LOCKED =
  "Your username can't be changed any more. Contact Barrels support if you need it changed.";

/** True when the API says the name is locked, not that the sign-in ended. */
async function isUsernameLocked(accessToken: string): Promise<boolean> {
  try {
    return (await getMyUsernameStatus(accessToken)).state === "locked";
  } catch {
    return false;
  }
}

/**
 * Save the person's own username. The API is the judge of the format, reserved
 * words, clashes and the change limit; its sentences for a refused name (422, 409)
 * are shown beside the field. Nothing the person typed is reported.
 */
export async function saveUsernameAction(
  _previous: UsernameFormState,
  formData: FormData
): Promise<UsernameFormState> {
  const values = { username: readField(formData, "username").toLowerCase() };
  if (!values.username || values.username.length > USERNAME_LIMIT) {
    return {
      fieldErrors: { username: "Enter a username." },
      formError: null,
      values,
    };
  }

  const session = await requireSession("/profile/username");
  const wrongAccount = pageRefusal(formData, session);
  if (wrongAccount) return { fieldErrors: {}, formError: wrongAccount, values };
  try {
    await setMyUsername(session.accessToken, { username: values.username });
  } catch (error) {
    if (
      isAuthApiError(error) &&
      (error.status === 422 || error.status === 409)
    ) {
      return {
        fieldErrors: { username: error.detail },
        formError: null,
        values,
      };
    }
    if (isRateLimited(error)) {
      return { fieldErrors: {}, formError: TOO_MANY_CHANGES, values };
    }
    if (isSignedOut(error)) {
      const locked = await isUsernameLocked(session.accessToken);
      return {
        fieldErrors: {},
        formError: locked ? USERNAME_LOCKED : SIGN_IN_AGAIN,
        values,
      };
    }
    reportError(error, "account-profile-username");
    return {
      fieldErrors: {},
      formError: "Your username could not be saved. Try again.",
      values,
    };
  }
  revalidateProfilePages();
  redirect("/profile?saved=username");
}
