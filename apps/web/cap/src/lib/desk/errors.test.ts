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
    expect(result.items).toEqual(["Website must be one address"]);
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
    expect(result.items).toEqual(["Website must be one address"]);
  });

  it.each([
    [
      "a rule of our own as its sentence alone",
      {
        loc: ["body", "offices_to_tell"],
        msg: "Value error, Each office can be on the list only once.",
        type: "value_error",
      },
      "Each office can be on the list only once.",
    ],
    [
      "a length with the name the form uses",
      {
        loc: ["body", "offices_to_tell", 1, "name"],
        msg: "String should have at most 200 characters",
        type: "string_too_long",
      },
      "Name (office 2): String should have at most 200 characters",
    ],
    [
      "a value deep inside the warning with every number that finds it",
      {
        loc: ["body", "info", 0, "areas", 1, "geocodes", 0, "value"],
        msg: "Field required",
        type: "missing",
      },
      "Value (area 2, geocode 1): Field required",
    ],
    [
      "a rule that opens with the API's name",
      {
        loc: ["body", "wmo_oid"],
        msg: "Value error, wmo_oid must be a WMO OID.",
      },
      "WMO OID must be a WMO OID.",
    ],
    [
      "a problem of the whole request",
      { loc: ["body"], msg: "Value error, Send the list first." },
      "Send the list first.",
    ],
  ])("shows %s, never an API field name or 'Value error'", (_, item, words) => {
    expect(describeDeskError(failure(422, [item])).items).toEqual([words]);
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
      "Key: Field required",
      "A is wrong",
      "B is wrong",
      "C is wrong",
      "D is wrong",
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
});
