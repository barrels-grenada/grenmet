import { describe, expect, it } from "vitest";
import { FOOTER_LINKS } from "./account-sections";

describe("account footer links", () => {
  it("sends Help to the contact page, because the footer is on every page", () => {
    expect(FOOTER_LINKS.find((link) => link.label === "Help")?.href).toBe(
      "https://barrels.gd/contact/"
    );
  });
});
