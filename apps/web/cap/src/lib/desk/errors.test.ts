import { describe, expect, it } from "vitest";
import { describeDeskError } from "./errors";

const SELF_APPROVAL_TITLE =
  /does not let you approve a warning you wrote or edited/u;
const NO_PERMISSION = /do not have permission/u;
const PATTERN_1 = /Not published/u;
const PATTERN_2 = /may or may not have gone through/u;

function failure(status: number, detail: unknown) {
  return Object.assign(new Error("failed"), {
    data: { detail },
    name: "ResponseError",
    status,
  });
}

describe("describeDeskError", () => {
  it("explains a refused self-approval from its code, not the status alone", () => {
    const refused = Object.assign(new Error("failed"), {
      data: {
        code: "CAP_SELF_APPROVAL_NOT_ALLOWED",
        detail: "The CAP approval policy",
      },
      name: "ResponseError",
      status: 403,
    });
    const result = describeDeskError(refused);
    expect(result.kind).toBe("not-allowed");
    expect(result.title).toMatch(SELF_APPROVAL_TITLE);
    expect(describeDeskError(failure(403, "Forbidden")).title).toMatch(
      NO_PERMISSION
    );
  });

  it("lists every CAP 1.2 schema problem from a refused publish", () => {
    const result = describeDeskError(
      failure(
        422,
        "CAP XML does not conform to the official CAP 1.2 schema: line 3: bad sent; line 9: missing area"
      )
    );
    expect(result.kind).toBe("schema");
    expect(result.title).toMatch(PATTERN_1);
    expect(result.items).toEqual(["line 3: bad sent", "line 9: missing area"]);
  });

  it("lists CAP check failures one by one", () => {
    const result = describeDeskError(
      failure(422, "Validation failed: Expires is in the past; No area")
    );
    expect(result.kind).toBe("validation");
    expect(result.items).toEqual(["Expires is in the past", "No area"]);
  });

  it("names the field for request validation errors", () => {
    const result = describeDeskError(
      failure(422, [
        { loc: ["body", "info", 0, "web"], msg: "web must be one address" },
      ])
    );
    expect(result.items).toEqual(["info › 0 › web: web must be one address"]);
  });

  it("names the field from the documented errors list of a 422", () => {
    // The API's ValidationErrorResponse: a fixed detail and the errors list.
    const result = describeDeskError(
      Object.assign(new Error("failed"), {
        data: {
          detail: "Validation error",
          errors: [
            {
              loc: ["body", "info", 0, "web"],
              msg: "web must be one address",
              type: "value_error",
            },
          ],
        },
        name: "ResponseError",
        status: 422,
      })
    );
    expect(result.kind).toBe("validation");
    expect(result.title).toBe("Some values could not be saved.");
    expect(result.items).toEqual(["info › 0 › web: web must be one address"]);
  });

  it("lists a repeated field problem once and at most five problems", () => {
    const same = { loc: ["body", "key"], msg: "Field required" };
    const many = ["a", "b", "c", "d", "e", "f", "g"].map((field) => ({
      loc: ["body", field],
      msg: `${field} is wrong`,
    }));
    const result = describeDeskError(
      Object.assign(new Error("failed"), {
        data: { detail: "Validation error", errors: [same, same, ...many] },
        name: "ResponseError",
        status: 422,
      })
    );
    expect(result.items).toEqual([
      "key: Field required",
      "a: a is wrong",
      "b: b is wrong",
      "c: c is wrong",
      "d: d is wrong",
    ]);
  });

  it("says a warning was changed when the API's comparison finds it", () => {
    const result = describeDeskError(
      Object.assign(new Error("failed"), {
        data: { code: "CAP_ALERT_CHANGED", detail: "Changed." },
        name: "ResponseError",
        status: 409,
      })
    );
    expect(result).toEqual({
      items: [],
      kind: "changed",
      status: 409,
      title:
        "This warning was changed after you opened it. Read it again before you go on.",
    });
  });

  it("explains the imported-alert confirmation", () => {
    const result = describeDeskError(
      failure(409, "This alert was imported. ... confirm_imported set to true.")
    );
    expect(result.kind).toBe("imported-confirm");
  });

  it("separates session, permission, state and outage", () => {
    expect(describeDeskError(failure(401, "x")).kind).toBe("session");
    expect(describeDeskError(failure(403, "x")).kind).toBe("not-allowed");
    expect(describeDeskError(failure(409, "Only a published")).kind).toBe(
      "state"
    );
    const outage = describeDeskError(new TypeError("fetch failed"));
    expect(outage.kind).toBe("unavailable");
    expect(outage.title).toMatch(PATTERN_2);
  });

  it.each([
    [
      "Set up two-step verification and save recovery codes in account security before using privileged staff tools (mfa_enrolment_required)",
      "Not done: your account has no two-step sign-in yet.",
    ],
    [
      "Sign in again with your authenticator or recovery code before using privileged staff tools",
      "Not done: your sign-in did not use your authenticator.",
    ],
  ])(
    "says that nothing was done when two-step sign-in is missing: %s",
    (detail, title) => {
      const error = describeDeskError(failure(403, detail));
      expect(error).toMatchObject({ kind: "two-step", status: 403, title });
      expect(error.items.join(" ")).toContain("Keep this page open");
      // The same words from a server that failed prove nothing about the action.
      expect(describeDeskError(failure(503, detail)).title).toMatch(PATTERN_2);
    }
  );

  it("names who is signed in and says what each of the two does next", () => {
    const error = describeDeskError({
      data: { code: "account_changed", signed_in: "Ben Next" },
      status: 412,
    });
    expect(error.kind).toBe("account");
    expect(error.title).toBe("Not done: Ben Next is signed in now.");
    const text = error.items.join(" ");
    expect(text).toContain("What was typed is still here");
    expect(text).toContain("Not Ben Next? Keep this page open");
    expect(text).toContain("Are you Ben Next? Reload this page");
  });

  it("asks for a reload when the page is older than the desk", () => {
    const error = describeDeskError({
      data: { code: "page_out_of_date", detail: "Reload the page." },
      status: 422,
    });
    expect(error).toMatchObject({ kind: "account", status: 422 });
    expect(error.items.join(" ")).toContain("reload the page");
  });
});

it("tells a locked desk from a session that has ended", () => {
  const title = (data: object) =>
    describeDeskError({ data, status: 401 }).title;
  expect(title({ code: "session_locked" })).toContain("The desk was locked");
  expect(title({})).toContain("has ended");
});
