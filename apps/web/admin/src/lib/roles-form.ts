// Validation and wording for the roles and people screens (ADR-0070 sections 1, 3 and 6).
// The API owns the rules and repeats them; this only refuses obvious mistakes before a
// round trip, maps refusals to fixed wording and keeps typed values for the form. Only
// fixed notice codes travel in URLs; API text is shown from form state, never a URL.

export const ROLE_NAME_MAX = 100;
export const ROLE_DESCRIPTION_MAX = 500;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export interface RoleFormValues {
  description: string;
  name: string;
}

export type RoleParse =
  | { ok: true; value: RoleFormValues; values: RoleFormValues }
  | { message: string; ok: false; values: RoleFormValues };

function read(formData: FormData, key: string): string {
  const value = formData.get(key);
  return typeof value === "string" ? value : "";
}

/** Trimmed values as typed, so a refused form can be refilled. */
export function collectRoleValues(formData: FormData): RoleFormValues {
  return {
    description: read(formData, "description").trim(),
    name: read(formData, "name").trim(),
  };
}

export function parseRoleFields(formData: FormData): RoleParse {
  const values = collectRoleValues(formData);
  if (values.name.length === 0) {
    return { message: "Enter a name for the role.", ok: false, values };
  }
  if (values.name.length > ROLE_NAME_MAX) {
    return {
      message: `The name can be ${ROLE_NAME_MAX} characters at most.`,
      ok: false,
      values,
    };
  }
  if (values.description.length > ROLE_DESCRIPTION_MAX) {
    return {
      message: `The description can be ${ROLE_DESCRIPTION_MAX} characters at most.`,
      ok: false,
      values,
    };
  }
  if (`${values.name}${values.description}`.includes("\u0000")) {
    return {
      message: "The fields contain a character that is not allowed.",
      ok: false,
      values,
    };
  }
  return { ok: true, value: values, values };
}

export function isUuid(value: string): boolean {
  return UUID.test(value);
}

// A step-up (403 `code="step_up_required"`) is read from the error code in
// roles-errors.ts, never from this detail text. This file only knows the rest.
const NO_AUTHENTICATOR = /superuser_mfa_required|mfa_enrolment_required/u;

export const SET_UP_AUTHENTICATOR_MESSAGE =
  "Set up your authenticator in account security before you change roles.";
export const SIGN_IN_AGAIN_MESSAGE =
  "Only a superuser with a two-step sign-in can change roles. If you are one, sign in again with your authenticator and try again.";

/** Wording for a refused write, from the status and the API's one-line detail. */
export function refusalFor(status: number, detail: string): string {
  if (status === 403) {
    if (NO_AUTHENTICATOR.test(detail)) return SET_UP_AUTHENTICATOR_MESSAGE;
    return SIGN_IN_AGAIN_MESSAGE;
  }
  if (status === 400 && detail.trim()) return detail;
  if (status === 404) return "That role or person no longer exists.";
  if (status === 422) return "Check the fields and try again.";
  return "The change was not made. Try again.";
}

/** The fixed notice code for a refused write that is sent back in a redirect. */
export function noticeCodeFor(status: number, detail: string): string {
  if (status === 403) {
    if (NO_AUTHENTICATOR.test(detail)) return "set-up-authenticator";
    return "sign-in-again";
  }
  if (status === 404) return "not-found";
  return "failed";
}

/** Fixed notices for the role and people pages. Nothing typed is reflected. */
export const ROLE_NOTICES: Record<string, string> = {
  "role-created": "Role created.",
  "role-saved": "Role saved.",
  "role-deleted": "Role deleted.",
  "role-granted": "Role granted.",
  "role-revoked": "Role revoked.",
  "role-still-held":
    "The role is still held after this change, so it did not fully take effect. It may also be held through an organisation or another link. Check the lists below.",
  "role-unverified":
    "The change was sent, but the person could not be read back to confirm it. Reload the page to check.",
  "account-restored":
    "Account restored. The person signs in with a code sent to the email address above.",
  "assignment-revoked": "Organisation role revoked.",
  "person-not-found": "No person has that email address.",
  "set-up-authenticator": SET_UP_AUTHENTICATOR_MESSAGE,
  "sign-in-again": SIGN_IN_AGAIN_MESSAGE,
  "not-found": "That role or person no longer exists.",
  failed: "The change was not made. Nothing changed. Try again.",
};

export function roleNoticeFor(code: string | undefined): string | null {
  return code && Object.hasOwn(ROLE_NOTICES, code)
    ? (ROLE_NOTICES[code] ?? null)
    : null;
}

/** State of the create, edit and delete forms (useActionState). `attempt` remounts the
 * fields so they show the values that were sent, including after a refusal. */
export interface RoleFormState {
  attempt: number;
  message: string | null;
  notice: string | null;
  /** The write needs a step-up; the code form shows inline and the values are kept. */
  stepUp: boolean;
  values: RoleFormValues;
}

export const EMPTY_ROLE_VALUES: RoleFormValues = { description: "", name: "" };

export function emptyRoleState(
  values: RoleFormValues = EMPTY_ROLE_VALUES
): RoleFormState {
  return { attempt: 0, message: null, notice: null, stepUp: false, values };
}

/** The next form state after a submit: bump the attempt, keep the sent values. */
export function nextRoleState(
  previous: RoleFormState,
  patch: Partial<Omit<RoleFormState, "attempt">>
): RoleFormState {
  return {
    attempt: previous.attempt + 1,
    message: null,
    notice: null,
    stepUp: false,
    values: previous.values,
    ...patch,
  };
}
