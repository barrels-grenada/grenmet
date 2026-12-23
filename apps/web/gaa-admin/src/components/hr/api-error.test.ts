import { describe, expect, it } from "vitest";
import { z } from "zod";
import { hrApiErrorMessage } from "./api-error";

describe("refused before anything was sent", () => {
  it("says what to check instead of that the server did not answer", () => {
    const parsed = z
      .object({ employee_number: z.string().min(3) })
      .safeParse({ employee_number: "" });
    expect(parsed.success).toBe(false);
    if (!parsed.success)
      expect(hrApiErrorMessage(parsed.error)).toBe(
        "Nothing was sent. Check the employee number."
      );
  });
});

describe("HR API error messages", () => {
  it("shows service validation details from both generated and PDF requests", () => {
    expect(
      hrApiErrorMessage({ data: { detail: "No opening balance recorded" } })
    ).toBe("No opening balance recorded");
    expect(
      hrApiErrorMessage({
        detail: "The employee does not belong to this department",
      })
    ).toBe("The employee does not belong to this department");
  });

  it("explains Pydantic field errors without repeating submitted personal values", () => {
    const result = hrApiErrorMessage({
      data: {
        detail: [
          {
            loc: ["body", "absence_start_time"],
            msg: "Use HH:MM",
            input: "private input",
          },
          {
            loc: ["body", "notes"],
            msg: "Must be shorter than 1000 characters",
            input: "private medical note",
          },
        ],
      },
    });
    expect(result).toBe(
      "absence start time: Use HH:MM; notes: Must be shorter than 1000 characters"
    );
    expect(result).not.toContain("private");
  });

  it("handles malformed validation data and network failures", () => {
    expect(hrApiErrorMessage({ detail: [null, {}, { msg: 12 }] })).toBe(
      "Something went wrong"
    );
    expect(hrApiErrorMessage(new Error("Network unavailable"))).toBe(
      "The server did not answer. Try again in a minute."
    );
  });

  it("gives one fixed sentence for a server error, whatever its words", () => {
    expect(
      hrApiErrorMessage({
        status: 503,
        data: { detail: "Upstream https://internal.example.invalid/private" },
      })
    ).toBe("The server did not answer. Try again in a minute.");
    expect(
      hrApiErrorMessage(
        new TypeError("Failed to fetch https://internal.example.invalid/api")
      )
    ).toBe("The server did not answer. Try again in a minute.");
  });

  it("keeps the API's words for a refusal", () => {
    expect(
      hrApiErrorMessage({
        status: 403,
        data: { detail: "Only HR can do this" },
      })
    ).toBe("Only HR can do this");
  });

  it("shows field errors from the API's documented validation envelope", () => {
    expect(
      hrApiErrorMessage({
        data: {
          detail: "Validation error",
          errors: [{ loc: ["body", "start_date"], msg: "Use a valid date" }],
        },
      })
    ).toBe("start date: Use a valid date");
  });
});
