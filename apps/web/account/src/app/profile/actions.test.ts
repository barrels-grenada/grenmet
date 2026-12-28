import { AuthApiError } from "@barrelsgd/auth";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { authApiFetch, redirect, reportError, revalidatePath } = vi.hoisted(
  () => ({
    authApiFetch: vi.fn(),
    redirect: vi.fn((url: string) => {
      throw new Error(`REDIRECT ${url}`);
    }),
    reportError: vi.fn(),
    revalidatePath: vi.fn(),
  })
);

vi.mock("@barrelsgd/auth/server", () => ({ authApiFetch }));
vi.mock("@/lib/auth-config", () => ({ getAuthConfig: () => ({}) }));
vi.mock("@/lib/report-error", () => ({ reportError }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    email: "kezia@example.com",
    name: null,
    userId: "11111111-1111-4111-8111-111111111111",
  })),
}));
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("next/navigation", () => ({ redirect }));

import type {
  AddressFormState,
  DateOfBirthFormState,
  NameFormState,
  PhoneFormState,
} from "@/lib/profile-form";
import {
  saveAddressAction,
  saveDateOfBirthAction,
  saveNameAction,
  savePhoneAction,
  savePreferredNameAction,
} from "./actions";

const NAME_START: NameFormState = {
  fieldErrors: {},
  formError: null,
  values: { first_name: "", last_name: "" },
};
const PHONE_START: PhoneFormState = {
  fieldErrors: {},
  formError: null,
  values: { phone: "" },
};
const PHONE_SENTENCE =
  "Enter the phone number with its country code, for example +1 473 440 1234";

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  data.set("account", "11111111-1111-4111-8111-111111111111");
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

beforeEach(() => {
  authApiFetch.mockReset();
  reportError.mockClear();
  revalidatePath.mockClear();
  redirect.mockClear();
});

describe("the newsletter box of the first step", () => {
  const TICKED = {
    first_name: "Kezia",
    last_name: "",
    newsletter: "on",
    onboarding: "1",
  };
  const calls = () => authApiFetch.mock.calls.map((call) => call[1]);

  it("joins the newsletter after the name is saved", async () => {
    authApiFetch.mockResolvedValue({});
    await expect(saveNameAction(NAME_START, form(TICKED))).rejects.toThrow(
      "REDIRECT /welcome?step=preferred"
    );
    expect(calls()).toEqual([
      "/auth/users/me/profile",
      "/auth/users/me/newsletter",
    ]);
    expect(authApiFetch.mock.calls[1]?.[3]).toMatchObject({
      body: { opt_in: true },
    });
  });

  it("changes nothing when it is not ticked, or on another page", async () => {
    authApiFetch.mockResolvedValue({});
    const { newsletter: _, ...unticked } = TICKED;
    const { onboarding: __, ...elsewhere } = TICKED;
    for (const fields of [unticked, elsewhere]) {
      await expect(
        saveNameAction(NAME_START, form(fields as Record<string, string>))
      ).rejects.toThrow("REDIRECT");
    }
    expect(calls()).not.toContain("/auth/users/me/newsletter");
  });

  it("goes on when only the newsletter fails", async () => {
    authApiFetch
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(new Error("down"));
    await expect(saveNameAction(NAME_START, form(TICKED))).rejects.toThrow(
      "REDIRECT /welcome?step=preferred"
    );
    expect(reportError).toHaveBeenCalledOnce();
  });
});

describe("onboarding steps (#3427)", () => {
  it("goes on to the preferred-name step after a name saved in the flow", async () => {
    authApiFetch.mockResolvedValue({});

    await expect(
      saveNameAction(
        NAME_START,
        form({ first_name: "Kezia", last_name: "", onboarding: "1" })
      )
    ).rejects.toThrow("REDIRECT /welcome?step=preferred");
  });

  it("saves a preferred name, or removes it when blank, then goes to the phone step", async () => {
    authApiFetch.mockResolvedValue({});
    const start = {
      fieldErrors: {},
      formError: null,
      values: { preferred_name: "" },
    };

    await expect(
      savePreferredNameAction(start, form({ preferred_name: "  Zoë " }))
    ).rejects.toThrow("REDIRECT /welcome?step=phone");
    expect(authApiFetch.mock.calls[0]?.[3]?.body).toEqual({
      preferred_name: "Zoë",
    });

    await expect(
      savePreferredNameAction(start, form({ preferred_name: "" }))
    ).rejects.toThrow("REDIRECT /welcome?step=phone");
    expect(authApiFetch.mock.calls[1]?.[3]?.body).toEqual({
      preferred_name: null,
    });
  });

  it("refuses a too-long preferred name before calling the API and reports nothing typed", async () => {
    const start = {
      fieldErrors: {},
      formError: null,
      values: { preferred_name: "" },
    };
    const long = await savePreferredNameAction(
      start,
      form({ preferred_name: "a".repeat(101) })
    );
    expect(long.fieldErrors.preferred_name).toBe(
      "Use 100 characters or fewer."
    );
    expect(authApiFetch).not.toHaveBeenCalled();

    authApiFetch.mockRejectedValue(new Error("boom Zoë"));
    const failed = await savePreferredNameAction(
      start,
      form({ preferred_name: "Zoë" })
    );
    expect(failed.formError).toBe("That could not be saved. Try again.");
    expect(failed.values.preferred_name).toBe("Zoë");
    expect(reportError).toHaveBeenCalledWith(
      expect.any(Error),
      "account-profile-preferred-name"
    );
  });

  it("goes on to the date-of-birth step after a phone saved in the flow", async () => {
    authApiFetch.mockResolvedValue({});

    await expect(
      savePhoneAction(
        PHONE_START,
        form({ onboarding: "1", phone: "+1 473 440 1234" })
      )
    ).rejects.toThrow("REDIRECT /welcome?step=address");
  });

  it("goes on to the photo step after a date of birth saved in the flow", async () => {
    authApiFetch.mockResolvedValue({});

    await expect(
      saveDateOfBirthAction(
        { fieldErrors: {}, formError: null, values: { date_of_birth: "" } },
        form({ date_of_birth: "1990-05-17", onboarding: "1" })
      )
    ).rejects.toThrow("REDIRECT /welcome?step=photo");
  });

  it("keeps a refused date of birth on the step with the later-only sentence", async () => {
    authApiFetch.mockRejectedValue(
      new AuthApiError(403, "Forbidden", [], "date_of_birth_later_only")
    );

    const state = await saveDateOfBirthAction(
      { fieldErrors: {}, formError: null, values: { date_of_birth: "" } },
      form({ date_of_birth: "1980-01-01", onboarding: "1" })
    );

    expect(state.formError).toContain("can only move to a later date");
    expect(redirect).not.toHaveBeenCalled();
  });

  it("keeps a refused step on the form with its error", async () => {
    const state = await savePhoneAction(
      PHONE_START,
      form({ onboarding: "1", phone: "abc" })
    );

    expect(state.fieldErrors.phone).toBe(PHONE_SENTENCE);
    expect(redirect).not.toHaveBeenCalled();
  });
});

const ADDRESS_START: AddressFormState = {
  fieldErrors: {},
  formError: null,
  values: { line_1: "", line_2: "", parish: "", town: "" },
};
const ADDRESS_FORM = {
  line_1: "12 Grand Anse Road",
  line_2: "",
  parish: "SAINT_GEORGE",
  town: "St. George's",
};

describe("saveAddressAction", () => {
  it("sends the whole address with a PATCH and returns to the profile", async () => {
    authApiFetch.mockResolvedValue({});

    await expect(
      saveAddressAction(ADDRESS_START, form(ADDRESS_FORM))
    ).rejects.toThrow("REDIRECT /profile?saved=address");

    expect(authApiFetch).toHaveBeenCalledWith(
      expect.anything(),
      "/auth/users/me/profile",
      expect.anything(),
      expect.objectContaining({
        body: {
          address: {
            line_1: "12 Grand Anse Road",
            line_2: null,
            parish: "SAINT_GEORGE",
            town: "St. George's",
          },
        },
        method: "PATCH",
      })
    );
    expect(revalidatePath).toHaveBeenCalledWith("/profile");
  });

  it("goes on to the date-of-birth step when saved inside the flow", async () => {
    authApiFetch.mockResolvedValue({});

    await expect(
      saveAddressAction(
        ADDRESS_START,
        form({ ...ADDRESS_FORM, onboarding: "1" })
      )
    ).rejects.toThrow("REDIRECT /welcome?step=dob");
  });

  it("removes the address when the remove button was used", async () => {
    authApiFetch.mockResolvedValue({});

    await expect(
      saveAddressAction(ADDRESS_START, form({ intent: "remove" }))
    ).rejects.toThrow("REDIRECT /profile?saved=address-removed");

    expect(authApiFetch).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ body: { address: null } })
    );
  });

  it("names every missing field and does not call the API", async () => {
    const state = await saveAddressAction(ADDRESS_START, form({}));

    expect(Object.keys(state.fieldErrors).sort()).toEqual([
      "line_1",
      "parish",
      "town",
    ]);
    expect(authApiFetch).not.toHaveBeenCalled();
  });

  it("refuses a parish outside the list before calling the API", async () => {
    const state = await saveAddressAction(
      ADDRESS_START,
      form({ ...ADDRESS_FORM, parish: "SAINT_LUCIA" })
    );

    expect(state.fieldErrors.parish).toBe("Choose the parish or island.");
    expect(state.values.town).toBe("St. George's");
    expect(authApiFetch).not.toHaveBeenCalled();
  });

  it("refuses an over-long line before calling the API", async () => {
    const state = await saveAddressAction(
      ADDRESS_START,
      form({ ...ADDRESS_FORM, line_1: "x".repeat(256) })
    );

    expect(state.fieldErrors.line_1).toBe("Use 255 characters or fewer.");
    expect(authApiFetch).not.toHaveBeenCalled();
  });

  it("says to wait on a rate limit and to sign in again on 401, without reporting", async () => {
    authApiFetch.mockRejectedValueOnce(
      new AuthApiError(429, "Too many requests")
    );
    const limited = await saveAddressAction(ADDRESS_START, form(ADDRESS_FORM));
    expect(limited.formError).toBe(
      "Too many changes. Wait a minute, then try again."
    );

    authApiFetch.mockRejectedValueOnce(new AuthApiError(401, "Unauthorized"));
    const signedOut = await saveAddressAction(
      ADDRESS_START,
      form(ADDRESS_FORM)
    );
    expect(signedOut.formError).toBe(
      "Your sign-in has ended. Sign in again, then save."
    );
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports a failure without the address and keeps what was typed", async () => {
    authApiFetch.mockRejectedValue(new Error("boom"));

    const state = await saveAddressAction(ADDRESS_START, form(ADDRESS_FORM));

    expect(state.formError).toBe("Your address could not be saved. Try again.");
    expect(state.values.line_1).toBe("12 Grand Anse Road");
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(reportError.mock.calls)).not.toContain("Grand Anse");
  });
});

describe("saveNameAction", () => {
  it("saves both names with a PATCH and returns to the profile", async () => {
    authApiFetch.mockResolvedValue({});

    await expect(
      saveNameAction(
        NAME_START,
        form({ first_name: " Kezia ", last_name: "Mitchell" })
      )
    ).rejects.toThrow("REDIRECT /profile?saved=name");

    expect(authApiFetch).toHaveBeenCalledWith(
      expect.anything(),
      "/auth/users/me/profile",
      expect.anything(),
      {
        accessToken: "tok-1",
        body: { first_name: "Kezia", last_name: "Mitchell" },
        method: "PATCH",
      }
    );
    expect(revalidatePath).toHaveBeenCalledWith("/");
    expect(revalidatePath).toHaveBeenCalledWith("/profile");
    expect(reportError).not.toHaveBeenCalled();
  });

  it("names the empty first name and does not call the API", async () => {
    const state = await saveNameAction(
      NAME_START,
      form({ first_name: "  ", last_name: "Mitchell" })
    );

    expect(state.fieldErrors).toEqual({ first_name: "Enter your first name." });
    expect(state.values).toEqual({ first_name: "", last_name: "Mitchell" });
    expect(authApiFetch).not.toHaveBeenCalled();
  });

  it("names the limit for an over-long name and does not call the API", async () => {
    const state = await saveNameAction(
      NAME_START,
      form({ first_name: "K".repeat(101), last_name: "Mitchell" })
    );

    expect(state.fieldErrors).toEqual({
      first_name: "Use 100 characters or fewer.",
    });
    expect(authApiFetch).not.toHaveBeenCalled();
  });

  it("saves a one-word name with a blank last name", async () => {
    authApiFetch.mockResolvedValue({});

    await expect(
      saveNameAction(NAME_START, form({ first_name: "Kezia", last_name: " " }))
    ).rejects.toThrow("REDIRECT /profile?saved=name");

    expect(authApiFetch).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ body: { first_name: "Kezia", last_name: "" } })
    );
  });

  it("says to wait on a rate limit, without reporting", async () => {
    authApiFetch.mockRejectedValue(new AuthApiError(429, "Too many requests"));

    const state = await saveNameAction(
      NAME_START,
      form({ first_name: "Kezia", last_name: "Mitchell" })
    );

    expect(state.formError).toBe(
      "Too many changes. Wait a minute, then try again."
    );
    expect(state.fieldErrors).toEqual({});
    expect(reportError).not.toHaveBeenCalled();
    expect(redirect).not.toHaveBeenCalled();
  });

  it("puts the API's reason beside the field it is about", async () => {
    authApiFetch.mockRejectedValue(
      new AuthApiError(422, "Validation error", [
        {
          loc: ["body", "first_name"],
          msg: "Value error, Enter a name",
          type: "value_error",
        },
      ])
    );

    const state = await saveNameAction(
      NAME_START,
      form({ first_name: "​.", last_name: "Mitchell" })
    );

    expect(state.fieldErrors).toEqual({ first_name: "Enter a name" });
    expect(state.formError).toBeNull();
    expect(reportError).not.toHaveBeenCalled();
    expect(redirect).not.toHaveBeenCalled();
  });

  it("reports an API failure and says so plainly, keeping what was typed", async () => {
    const failure = new AuthApiError(500, "Internal Server Error");
    authApiFetch.mockRejectedValue(failure);

    const state = await saveNameAction(
      NAME_START,
      form({ first_name: "Kezia", last_name: "Mitchell" })
    );

    expect(state.formError).toBe("Your name could not be saved. Try again.");
    expect(state.fieldErrors).toEqual({});
    expect(state.values).toEqual({
      first_name: "Kezia",
      last_name: "Mitchell",
    });
    expect(reportError).toHaveBeenCalledWith(failure, "account-profile-name");
    // Only the error and the area: nothing the person typed.
    expect(JSON.stringify(reportError.mock.calls)).not.toContain("Kezia");
  });

  it("asks for a fresh sign-in on 401 without reporting", async () => {
    authApiFetch.mockRejectedValue(new AuthApiError(401, "Sign in again"));

    const state = await saveNameAction(
      NAME_START,
      form({ first_name: "Kezia", last_name: "Mitchell" })
    );

    expect(state.formError).toBe(
      "Your sign-in has ended. Sign in again, then save."
    );
    expect(reportError).not.toHaveBeenCalled();
  });
});

describe("savePhoneAction", () => {
  it("sends what was typed and lets the API store it", async () => {
    authApiFetch.mockResolvedValue({});

    await expect(
      savePhoneAction(PHONE_START, form({ phone: " +1 (473) 440-1234 " }))
    ).rejects.toThrow("REDIRECT /profile?saved=phone");

    expect(authApiFetch).toHaveBeenCalledWith(
      expect.anything(),
      "/auth/users/me/profile",
      expect.anything(),
      {
        accessToken: "tok-1",
        body: { phone: "+1 (473) 440-1234" },
        method: "PATCH",
      }
    );
    expect(revalidatePath).toHaveBeenCalledWith("/");
    expect(revalidatePath).toHaveBeenCalledWith("/profile");
  });

  it("removes the number when the field is blank", async () => {
    authApiFetch.mockResolvedValue({});

    await expect(
      savePhoneAction(PHONE_START, form({ phone: "  " }))
    ).rejects.toThrow("REDIRECT /profile?saved=phone-removed");

    expect(authApiFetch).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ body: { phone: null } })
    );
  });

  it("refuses text with no digits before calling the API", async () => {
    const state = await savePhoneAction(
      PHONE_START,
      form({ phone: "call me" })
    );

    expect(state.fieldErrors).toEqual({ phone: PHONE_SENTENCE });
    expect(state.values).toEqual({ phone: "call me" });
    expect(authApiFetch).not.toHaveBeenCalled();
  });

  it("shows the API's reason beside the field for a number it cannot read", async () => {
    authApiFetch.mockRejectedValue(
      new AuthApiError(422, "Validation error", [
        {
          loc: ["body", "phone"],
          msg: `Value error, ${PHONE_SENTENCE}`,
          type: "value_error",
        },
      ])
    );

    const state = await savePhoneAction(
      PHONE_START,
      form({ phone: "440 1234" })
    );

    expect(state.fieldErrors).toEqual({ phone: PHONE_SENTENCE });
    expect(state.values).toEqual({ phone: "440 1234" });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("says to wait on a rate limit, without reporting", async () => {
    authApiFetch.mockRejectedValue(new AuthApiError(429, "Too many requests"));

    const state = await savePhoneAction(
      PHONE_START,
      form({ phone: "+14734401234" })
    );

    expect(state.formError).toBe(
      "Too many changes. Wait a minute, then try again."
    );
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports an API failure with no phone number in the report", async () => {
    const failure = new AuthApiError(503, "Service unavailable");
    authApiFetch.mockRejectedValue(failure);

    const state = await savePhoneAction(
      PHONE_START,
      form({ phone: "+14734401234" })
    );

    expect(state.formError).toBe(
      "Your phone number could not be saved. Try again."
    );
    expect(state.values).toEqual({ phone: "+14734401234" });
    expect(reportError).toHaveBeenCalledWith(failure, "account-profile-phone");
    expect(JSON.stringify(reportError.mock.calls)).not.toContain("4734401234");
  });
});

describe("saveDateOfBirthAction", () => {
  const DOB_START: DateOfBirthFormState = {
    fieldErrors: {},
    formError: null,
    values: { date_of_birth: "" },
  };

  it("sends the date with a PATCH and returns to the profile", async () => {
    authApiFetch.mockResolvedValue({});

    await expect(
      saveDateOfBirthAction(DOB_START, form({ date_of_birth: "1990-05-17" }))
    ).rejects.toThrow("REDIRECT /profile?saved=date-of-birth");

    expect(authApiFetch).toHaveBeenCalledWith(
      expect.anything(),
      "/auth/users/me/profile",
      expect.anything(),
      {
        accessToken: "tok-1",
        body: { date_of_birth: "1990-05-17" },
        method: "PATCH",
      }
    );
  });

  it("removes the date when the remove button was used", async () => {
    authApiFetch.mockResolvedValue({});

    await expect(
      saveDateOfBirthAction(DOB_START, form({ intent: "remove" }))
    ).rejects.toThrow("REDIRECT /profile?saved=date-of-birth-removed");

    expect(authApiFetch).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ body: { date_of_birth: null } })
    );
  });

  it("refuses a blank or malformed date before calling the API", async () => {
    const result = await saveDateOfBirthAction(
      DOB_START,
      form({ date_of_birth: "" })
    );

    expect(result.fieldErrors.date_of_birth).toBe("Enter a date of birth.");
    expect(authApiFetch).not.toHaveBeenCalled();
  });

  it("says the later-only rule on a 403, not that the sign-in ended", async () => {
    authApiFetch.mockRejectedValue(
      new AuthApiError(403, "Forbidden", [], "date_of_birth_later_only")
    );

    const result = await saveDateOfBirthAction(
      DOB_START,
      form({ date_of_birth: "1980-01-01" })
    );

    expect(result.formError).toContain("can only move to a later date");
    expect(result.values.date_of_birth).toBe("1980-01-01");
    expect(reportError).not.toHaveBeenCalled();
  });

  it("treats a step-up or two-step 403 as a sign-in problem, not the later-only rule", async () => {
    authApiFetch.mockRejectedValue(
      new AuthApiError(403, "Forbidden", [], "two_step_session_required")
    );

    const result = await saveDateOfBirthAction(
      DOB_START,
      form({ date_of_birth: "1990-05-17" })
    );

    expect(result.formError).toBe(
      "Your sign-in has ended. Sign in again, then save."
    );
  });

  it("never reports the date when the save fails", async () => {
    authApiFetch.mockRejectedValue(new Error("boom"));

    const result = await saveDateOfBirthAction(
      DOB_START,
      form({ date_of_birth: "1990-05-17" })
    );

    expect(result.formError).toBe(
      "Your date of birth could not be saved. Try again."
    );
    expect(JSON.stringify(reportError.mock.calls)).not.toContain("1990");
  });
});

describe.each([
  ["22222222-2222-4222-8222-222222222222", "another account is signed in now"],
  ["", "this page is out of date"],
])("a page of %j", (account, why) => {
  const start = { fieldErrors: {}, formError: null, values: {} as never };
  it.each([
    ["names", saveNameAction, { first_name: "Kezia" }],
    ["preferred name", savePreferredNameAction, { preferred_name: "Kez" }],
    ["phone", savePhoneAction, { phone: "+14734401234" }],
    ["address", saveAddressAction, { intent: "remove" }],
    ["birth date", saveDateOfBirthAction, { date_of_birth: "1990-05-17" }],
  ])("saves no %s", async (_name, save, fields) => {
    const state = await save(start, form({ ...fields, account }));
    expect(state.formError).toContain(`Nothing was changed: ${why}`);
    expect(authApiFetch).not.toHaveBeenCalled();
  });
});
