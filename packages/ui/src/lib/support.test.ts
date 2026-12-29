import { describe, expect, it } from "vitest";
import {
  BARRELS_SUPPORT_EMAIL,
  BARRELS_SUPPORT_HREF,
  barrelsContactHref,
} from "./support";

describe("Barrels support address", () => {
  it("uses the monitored support mailbox", () => {
    expect(BARRELS_SUPPORT_EMAIL).toBe("support@barrels.gd");
    expect(BARRELS_SUPPORT_HREF).toBe("mailto:support@barrels.gd");
  });

  it("links the contact page of the app's own environment", () => {
    for (const own of [undefined, "https://docs.barrels.gd"])
      expect(barrelsContactHref(own)).toBe("https://barrels.gd/contact/");
    expect(barrelsContactHref("https://docs.staging.barrels.gd")).toBe(
      "https://barrels.staging.barrels.gd/contact/"
    );
  });
});
