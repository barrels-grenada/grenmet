import { describe, expect, it } from "vitest";
import { CONSOLE_NAV } from "./console-nav";

describe("console navigation for bookings listings", () => {
  it("sits with the other platform review screens, next to moderation", () => {
    const platform = CONSOLE_NAV.find((group) => group.id === "platform");
    const urls = platform?.items.map((item) => item.url) ?? [];
    expect(urls).toContain("/bookings/listings");
    expect(urls.indexOf("/bookings/listings")).toBe(
      urls.indexOf("/moderation") + 1
    );
  });
});
