"use server";

// Settings > Payments > WiPay account. Owners and admins only; each action
// re-checks the session and the organisation from the person's own list by slug
// before any API call, and FastAPI checks the role again. The secrets (account
// number, API key, webhook secret) arrive in the form and leave for the API
// only: nothing here returns them, logs them or puts them in a redirect. Live
// approval is the owner's, in the admin console, so no action here sends live.

import { ResponseError } from "@barrelsgd/api-client";
import type { Route } from "next";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { reportError } from "@/lib/report-error";
import { getSession } from "@/lib/session";
import type { ActionState } from "@/lib/studio-action-state";
import {
  findOrganisation,
  listMerchantAccounts,
  saveWipayAccount,
  startWipayTestCheckout,
} from "@/lib/studio-api";
import type { StudioFailure } from "@/lib/studio-errors";
import { ADMIN_REQUIRED, settingsFailure } from "@/lib/studio-errors";
import { canManageBookings } from "@/lib/studio-view";
import { wipayAccount, wipayEnvironmentToSend } from "@/lib/wipay-account";

const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/u;
const DIGITS = /^\d{1,20}$/u;
const SETTINGS_PATH = (orgSlug: string) => `/studio/${orgSlug}/settings`;

const NOT_FOUND: StudioFailure = {
  kind: "not_found",
  message: "We could not find that business.",
  nextStep: "Go back to your businesses and choose again.",
};

const fail = (failure: StudioFailure): ActionState => ({
  status: "error",
  ...failure,
});

const invalid = (message: string): ActionState =>
  fail({
    kind: "invalid",
    message,
    nextStep: "Check the field and try again.",
  });

/**
 * A WiPay refusal. A 401 here means the studio's session is not accepted for
 * payments, not that the person is signed out, so it is reported and shown
 * rather than sent to sign-in (that would loop).
 */
function wipayFailure(error: unknown): StudioFailure {
  if (ResponseError.is(error) && error.status === 401) {
    reportError(error, "studio");
    return {
      kind: "unavailable",
      message: "We could not open your WiPay account just now.",
      nextStep: "Reload the page. If it keeps happening, tell Barrels.",
    };
  }
  if (ResponseError.is(error) && error.status === 503) {
    return {
      kind: "unavailable",
      message: "WiPay is not switched on for Barrels yet.",
      nextStep: "Try again later, or ask Barrels.",
    };
  }
  if (!ResponseError.is(error) || error.status >= 500) {
    reportError(error, "studio");
  }
  return settingsFailure(error);
}

/** The signed-in person's access and the organisation, or a refusal state. */
async function authorise(
  orgSlug: string
): Promise<
  | { ok: true; accessToken: string; organisationId: string }
  | { ok: false; state: ActionState }
> {
  if (!SLUG.test(orgSlug)) {
    return { ok: false, state: fail(NOT_FOUND) };
  }
  const session = await getSession();
  if (!session) {
    redirect(
      `/signin?${new URLSearchParams({ returnTo: SETTINGS_PATH(orgSlug) })}`
    );
  }
  try {
    const org = await findOrganisation(session.accessToken, orgSlug);
    if (!org) {
      return { ok: false, state: fail(NOT_FOUND) };
    }
    if (!canManageBookings(org.role)) {
      return { ok: false, state: fail(ADMIN_REQUIRED) };
    }
    return {
      ok: true,
      accessToken: session.accessToken,
      organisationId: org.id,
    };
  } catch (error) {
    return { ok: false, state: fail(wipayFailure(error)) };
  }
}

/**
 * Saves the account number, and replaces the API key and webhook secret when
 * they are typed. A blank field keeps what is stored. The environment is never
 * taken from the form.
 */
export async function saveWipayAccountAction(
  orgSlug: string,
  _previous: ActionState,
  formData: FormData
): Promise<ActionState> {
  const auth = await authorise(orgSlug);
  if (!auth.ok) {
    return auth.state;
  }
  const text = (name: string): string => {
    const value = formData.get(name);
    return typeof value === "string" ? value.trim() : "";
  };
  const accountNumber = text("accountNumber");
  const apiKey = text("apiKey");
  const webhookSecret = text("webhookSecret");
  if (accountNumber !== "" && !DIGITS.test(accountNumber)) {
    return invalid("The WiPay account number is digits only.");
  }
  try {
    const stored = wipayAccount(
      (await listMerchantAccounts(auth.accessToken, auth.organisationId)).data
    );
    await saveWipayAccount(auth.accessToken, auth.organisationId, {
      environment: wipayEnvironmentToSend(stored),
      enabled: stored?.enabled ?? false,
      ...(accountNumber === "" ? {} : { account_number: accountNumber }),
      ...(apiKey === "" ? {} : { api_key: apiKey }),
      ...(webhookSecret === "" ? {} : { webhook_secret: webhookSecret }),
    });
  } catch (error) {
    return fail(wipayFailure(error));
  }
  revalidatePath(SETTINGS_PATH(orgSlug));
  return {
    status: "success",
    message:
      "WiPay account saved. Run a test checkout before you take deposits through WiPay.",
  };
}

/** Switches the account on or off. Omitted secrets keep what is stored. */
export async function setWipayEnabledAction(
  orgSlug: string,
  _previous: ActionState,
  formData: FormData
): Promise<ActionState> {
  const auth = await authorise(orgSlug);
  if (!auth.ok) {
    return auth.state;
  }
  const enabled = formData.get("enabled") === "true";
  try {
    const stored = wipayAccount(
      (await listMerchantAccounts(auth.accessToken, auth.organisationId)).data
    );
    if (enabled && !stored?.has_credentials) {
      return invalid(
        "Save the account number, API key and webhook secret before you switch WiPay on."
      );
    }
    await saveWipayAccount(auth.accessToken, auth.organisationId, {
      environment: wipayEnvironmentToSend(stored),
      enabled,
    });
  } catch (error) {
    return fail(wipayFailure(error));
  }
  revalidatePath(SETTINGS_PATH(orgSlug));
  return {
    status: "success",
    message: enabled ? "WiPay is switched on." : "WiPay is switched off.",
  };
}

/**
 * Starts the sandbox test checkout and sends the person to WiPay's page. Only
 * an https address is followed; anything else is refused.
 */
export async function startWipayTestCheckoutAction(
  orgSlug: string,
  _previous: ActionState,
  _formData: FormData
): Promise<ActionState> {
  const auth = await authorise(orgSlug);
  if (!auth.ok) {
    return auth.state;
  }
  let target: string | null = null;
  try {
    const checkout = await startWipayTestCheckout(
      auth.accessToken,
      auth.organisationId
    );
    target = checkout.checkout_url ?? null;
  } catch (error) {
    return fail(wipayFailure(error));
  }
  if (target === null || !isHttps(target)) {
    reportError(
      new Error("WiPay test checkout had no https address"),
      "studio"
    );
    return fail({
      kind: "unavailable",
      message: "WiPay did not give a payment page.",
      nextStep: "Try again in a moment.",
    });
  }
  // Outside the try: redirect throws to end the action.
  // The WiPay page is an external https address, not an app route.
  redirect(target as Route);
}

function isHttps(value: string): boolean {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}
