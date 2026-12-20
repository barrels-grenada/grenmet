import {
  contactSendSiteContactMessage,
  ResponseError,
} from "@barrelsgd/api-client";
import type { ContactInput } from "@/lib/contact";
import { CONTACT_SITE_KEY } from "@/lib/contact";
import { reportError } from "@/lib/report-error";

export type ContactResult = { ok: true } | { ok: false; message: string };

/**
 * Posts the contact message straight from the browser to the per-site FastAPI
 * route at the API origin chosen when the site was built. FastAPI stores the
 * message, applies the site's Turnstile policy and rate limit (it sees the
 * visitor's own address) and emails the site's inbox. No business rules here.
 *
 * Refusals the visitor can act on come back as `{ ok: false }` with a message.
 * Any other API failure is reported before the fallback message is returned.
 * Network failures are thrown to the caller.
 */
export async function submitContact({
  apiUrl,
  input,
}: {
  apiUrl: string;
  input: ContactInput;
}): Promise<ContactResult> {
  const { name, email, subject, message, turnstileToken } = input;
  try {
    await contactSendSiteContactMessage({
      baseURL: apiUrl,
      path: { site_key: CONTACT_SITE_KEY },
      body: {
        name,
        email,
        subject,
        message,
        turnstile_token: turnstileToken,
      },
    }).unwrap();
    return { ok: true };
  } catch (error) {
    if (!(error instanceof ResponseError)) {
      throw error;
    }
    // Turnstile rejected or missing: the API answers 400.
    if (error.status === 400) {
      return { ok: false, message: "Verification failed. Please try again." };
    }
    // The API read the form as invalid although the schema accepted it.
    if (error.status === 422) {
      return {
        ok: false,
        message: "Please check your details and try again.",
      };
    }
    // Unknown site or contact switched off: a refusal, not a fault.
    if (error.status === 404) {
      return {
        ok: false,
        message: "Contact messages are not available right now.",
      };
    }
    if (error.status === 429) {
      return {
        ok: false,
        message: "Too many messages. Please try again shortly.",
      };
    }
    // 5xx (including Turnstile misconfiguration as 503): a fault.
    reportError(error, "mbia-contact-api");
    return {
      ok: false,
      message: "We could not send your message. Please try again later.",
    };
  }
}
