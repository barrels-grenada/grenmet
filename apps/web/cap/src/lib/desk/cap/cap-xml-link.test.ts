import { describe, expect, it } from "vitest";
import { capXmlPath } from "./cap-xml-link";

describe("capXmlPath", () => {
  it("points at the desk route for the alert id", () => {
    expect(capXmlPath("11111111-2222-4333-8444-555555555555")).toBe(
      "/desk/alerts/11111111-2222-4333-8444-555555555555/xml"
    );
  });

  it("cannot be turned into another path by its id", () => {
    const path = capXmlPath("../../desk/settings");
    expect(path.startsWith("/desk/alerts/")).toBe(true);
    expect(path).not.toContain("/desk/settings");
    expect(path.split("/")).toHaveLength(5);
  });
});
