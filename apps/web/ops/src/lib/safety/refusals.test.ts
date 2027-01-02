import { describe, expect, it } from "vitest";
import { OpsApiError } from "@/lib/api";
import { refusal } from "@/lib/safety/refusals";

describe("refusal", () => {
  it("says which time is in the future, not only to check the fields", () => {
    const error = new OpsApiError(
      422,
      "The time it happened cannot be in the future"
    );
    expect(refusal(error)).toMatchObject({
      kind: "failed",
      message:
        "The time it happened cannot be in the future. Correct it, or leave it blank.",
    });
  });
});
