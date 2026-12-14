import { describe, expect, it } from "vitest";
import { intakeEndpoint } from "./error-intake";

describe("intakeEndpoint", () => {
  it("names the public intake on the configured API origin", () => {
    expect(intakeEndpoint("https://api.barrels.gd")).toBe(
      "https://api.barrels.gd/api/v1/monitoring/public/client-errors"
    );
  });

  it("is empty when no API origin is set, so nothing is sent", () => {
    expect(intakeEndpoint("")).toBe("");
  });
});
