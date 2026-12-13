// The studio's side of API failures: turns the generated client's errors into
// a message a staff member can act on. Anything that is not an API response
// (a network fault, a bug) is rethrown so it reaches `error.tsx`.

import { ResponseError } from "@barrelsgd/api-client";

export type StudioFailureKind =
  | "signed_out"
  | "forbidden"
  | "not_found"
  | "invalid"
  | "conflict"
  | "confirm_required"
  | "unavailable";

export interface StudioFailure {
  kind: StudioFailureKind;
  message: string;
  /** What to do next, shown beside the message. */
  nextStep: string;
}

export function studioFailure(error: unknown): StudioFailure {
  if (!ResponseError.is(error)) {
    throw error;
  }
  switch (error.status) {
    case 401:
      return {
        kind: "signed_out",
        message: "Your session has ended.",
        nextStep: "Sign in again to continue.",
      };
    case 403:
      return {
        kind: "forbidden",
        message: "You are not a member of this business.",
        nextStep: "Ask the business owner to invite you, then try again.",
      };
    case 404:
      return {
        kind: "not_found",
        message: "We could not find that.",
        nextStep: "Go back to the agenda and choose again.",
      };
    case 400:
    case 422:
      return {
        kind: "invalid",
        message: "That date range or filter is not valid.",
        nextStep: "Choose another day, or clear the provider filter.",
      };
    default:
      return {
        kind: "unavailable",
        message: "The agenda is not available right now.",
        nextStep: "Try again in a moment.",
      };
  }
}

/** A member (not an admin) tried to change a booking. */
export const ADMIN_REQUIRED: StudioFailure = {
  kind: "forbidden",
  message: "You need admin access to change bookings.",
  nextStep: "Ask the business owner to make you an admin, then try again.",
};

/**
 * Failures of a booking action (confirm, decline, cancel, no-show, complete).
 * A 403 here means the person is a member but not an admin; a 409 means the
 * booking changed under them, so the page is refreshed and says so.
 */
export function actionFailure(error: unknown): StudioFailure {
  const unavailable: StudioFailure = {
    kind: "unavailable",
    message: "We could not save that change.",
    nextStep: "Try again in a moment.",
  };
  if (!ResponseError.is(error)) {
    return unavailable;
  }
  switch (error.status) {
    case 403:
      return ADMIN_REQUIRED;
    case 409:
      return {
        kind: "conflict",
        message:
          "This booking has already changed (it may already be cancelled or finished).",
        nextStep:
          "It was updated by someone else, or the time is no longer free. The page has refreshed; check its status and try again.",
      };
    case 400:
    case 422:
      return {
        kind: "invalid",
        message: "That change was not accepted.",
        nextStep: "Check the reason and try again.",
      };
    case 401:
    case 404:
      return studioFailure(error);
    default:
      return unavailable;
  }
}

/** A member (not an admin) tried to change the settings. */
export const SETTINGS_REFUSED: StudioFailure = {
  kind: "forbidden",
  message: "This business can't change booking settings right now.",
  nextStep:
    "Its bookings access may have changed. Reload, or ask a Barrels admin.",
};

export const SETTINGS_ADMIN_REQUIRED: StudioFailure = {
  kind: "forbidden",
  message: "You need admin access to change settings.",
  nextStep: "Ask the business owner to make you an admin, then try again.",
};

/** The fixed `detail` of the documented request-validation 422. */
const VALIDATION_FALLBACK = "Validation error";

/**
 * The API's messages as text: `detail` as a string (AppException), or the
 * `msg` of each item in `detail[]` (FastAPI request validation) or `errors[]`
 * (the app's own validation handler). Nothing else is matched.
 */
/** Stable `code` of the API's 403 that asks for a fresh "Confirm it's you". */
export const RECENT_SIGN_IN_REQUIRED_CODE = "recent_sign_in_required";

/** The machine-readable `code` of an API error body, or "". */
export function errorCode(data: unknown): string {
  if (typeof data !== "object" || data === null || !("code" in data)) {
    return "";
  }
  return typeof data.code === "string" ? data.code : "";
}

export function detailText(data: unknown): string {
  // A plain-text body (a proxy's 403 or 409) is the message itself.
  if (typeof data === "string") {
    return data;
  }
  if (typeof data !== "object" || data === null) {
    return "";
  }
  const { detail, errors } = data as { detail?: unknown; errors?: unknown };
  const messagesOf = (list: unknown): string[] =>
    (Array.isArray(list) ? list : [])
      .map((item) =>
        typeof item === "object" && item !== null && "msg" in item
          ? String((item as { msg: unknown }).msg)
          : ""
      )
      .filter(Boolean);
  if (typeof detail === "string") {
    // The documented validation envelope carries a fixed detail; its errors
    // hold the words the rules need (for example "reserved").
    const head = detail === VALIDATION_FALLBACK ? [] : [detail];
    return [...head, ...messagesOf(errors)].join("; ");
  }
  return messagesOf(Array.isArray(detail) ? detail : errors).join("; ");
}

const RULES: ReadonlyArray<{ match: RegExp; failure: StudioFailure }> = [
  {
    match: /cannot become an add-on/iu,
    failure: {
      kind: "conflict",
      message:
        "This service has upcoming bookings, so it cannot become an add-on yet.",
      nextStep:
        "Move or cancel those bookings, or keep it as a main service, then save again.",
    },
  },
  {
    match: /already in use/iu,
    failure: {
      kind: "conflict",
      message: "That booking address is already in use.",
      nextStep: "Choose another address and save again.",
    },
  },
  {
    match: /reserved/iu,
    failure: {
      kind: "invalid",
      message: "That booking address is reserved by the platform.",
      nextStep: "Choose another address and save again.",
    },
  },
  {
    match: /deposit cannot exceed/iu,
    failure: {
      kind: "invalid",
      message: "The deposit cannot exceed the price.",
      nextStep: "Lower the deposit or raise the price, then save again.",
    },
  },
  {
    match: /unknown iana timezone/iu,
    failure: {
      kind: "invalid",
      message: "That timezone is not recognised.",
      nextStep: "Use a name like America/Grenada.",
    },
  },
  {
    match: /finished upload/iu,
    failure: {
      kind: "conflict",
      message: "That image did not finish uploading for this business.",
      nextStep: "Upload the image again, then save the profile.",
    },
  },
  {
    match: /overlap/iu,
    failure: {
      kind: "invalid",
      message: "Two working periods on the same day overlap.",
      nextStep: "Make each period start after the one before it ends.",
    },
  },
];

/**
 * Failures of a settings save, using the API's own error strings (reserved or
 * taken address, deposit above price, unknown timezone, overlapping hours).
 * Anything else that is not an API response is "unavailable".
 */
export function settingsFailure(error: unknown): StudioFailure {
  const unavailable: StudioFailure = {
    kind: "unavailable",
    message: "We could not save that change.",
    nextStep: "Try again in a moment.",
  };
  if (!ResponseError.is(error)) {
    return unavailable;
  }
  switch (error.status) {
    case 401:
      return studioFailure(error);
    case 403:
      if (errorCode(error.data) === RECENT_SIGN_IN_REQUIRED_CODE) {
        // The save is allowed; it needs a fresh "Confirm it's you" first (#3618).
        return {
          kind: "confirm_required",
          message:
            detailText(error.data) ||
            "Confirm it's you before changing payment settings.",
          nextStep: "Confirm it's you below, and the change is saved.",
        };
      }
      // Our own role check ran first, so this is not about the person's role.
      return SETTINGS_REFUSED;
    case 404:
      return {
        kind: "not_found",
        message: "That item no longer exists.",
        nextStep: "Reload the settings and try again.",
      };
    case 409:
    case 400:
    case 422: {
      const text = detailText(error.data);
      const known = RULES.find((rule) => rule.match.test(text));
      if (known) {
        return known.failure;
      }
      return error.status === 409
        ? {
            kind: "conflict",
            message: "That change clashes with another one.",
            nextStep: "Reload the settings and try again.",
          }
        : {
            kind: "invalid",
            message: "The settings were not accepted.",
            nextStep: "Check each field and save again.",
          };
    }
    default:
      return unavailable;
  }
}

/**
 * A 429 on an upload: the daily byte limit (code `UPLOAD_DAILY_LIMIT`, whose
 * detail says "try again tomorrow") or the per-minute request limit, whose body
 * has no detail. "Try again in a moment" would be wrong advice for the first.
 */
function uploadLimitFailure(
  data: unknown,
  what: "logo" | "cover photo" | "photograph"
): StudioFailure {
  const code =
    typeof data === "object" && data !== null && "code" in data
      ? data.code
      : undefined;
  // The API's code for an account past its daily upload bytes (#2346).
  if (code !== "UPLOAD_DAILY_LIMIT") {
    return {
      kind: "unavailable",
      message: "Too many uploads in a short time.",
      nextStep: `Wait a minute, then upload the ${what} again.`,
    };
  }
  const text = detailText(data);
  let message = "Your account has reached today's upload limit.";
  if (text !== "") {
    message = text.endsWith(".") ? text : `${text}.`;
  }
  return {
    kind: "unavailable",
    message,
    nextStep:
      what === "photograph"
        ? "Your other settings are not affected."
        : `You can still save the profile without a new ${what}.`,
  };
}

/**
 * A logo upload that failed at the start, the transfer or the confirm step. The
 * API's own sentences are already plain ("The image has too many pixels"), so a
 * 409 or 422 shows them, a 429 names the limit; anything else is a generic retry.
 */
export function logoUploadFailure(
  error: unknown,
  what: "logo" | "cover photo" | "photograph" = "logo"
): StudioFailure {
  const retry: StudioFailure = {
    kind: "unavailable",
    message: `The ${what} could not be uploaded.`,
    nextStep: "Try again in a moment.",
  };
  if (!ResponseError.is(error)) {
    return retry;
  }
  switch (error.status) {
    case 401:
      return studioFailure(error);
    case 403:
      return SETTINGS_REFUSED;
    case 409:
    case 422: {
      const text = detailText(error.data);
      if (text === "") {
        return {
          ...retry,
          nextStep:
            error.status === 409
              ? "Start the upload again."
              : "Choose a different image and try again.",
        };
      }
      return {
        kind: error.status === 409 ? "conflict" : "invalid",
        message: text.endsWith(".") ? text : `${text}.`,
        nextStep: "Choose a different image and try again.",
      };
    }
    case 429:
      return uploadLimitFailure(error.data, what);
    case 503:
      // A gallery photograph is its own record, saved the moment it is added, so
      // "save the profile without it" would be wrong advice for one.
      if (what === "photograph") {
        return {
          kind: "unavailable",
          message: "Photo uploads are not available right now.",
          nextStep: "Try again later. Your other settings are not affected.",
        };
      }
      return {
        kind: "unavailable",
        message: `${what === "logo" ? "Logo" : "Cover photo"} uploads are not available right now.`,
        nextStep: `Save the profile without a new ${what}, or try again later.`,
      };
    default:
      return retry;
  }
}
