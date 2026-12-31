import { describe, expect, it } from "vitest";
import { nextPage } from "./next-page";

const HERE =
  "https://ops.example.com/gaa/actions?kind=opslog.handover&id=olh_1";

describe("nextPage", () => {
  it("reads the same page again, not only scrolls to its end", () => {
    expect(nextPage(undefined, `${HERE}#new`)).toBe(HERE);
    expect(
      nextPage("/gaa/actions#a", "https://ops.example.com/gaa/actions")
    ).toBe("https://ops.example.com/gaa/actions");
  });

  it("keeps the place on another page", () => {
    expect(nextPage("/gaa/actions?made=ole_1#ole_1", `${HERE}#new`)).toBe(
      "https://ops.example.com/gaa/actions?made=ole_1#ole_1"
    );
  });
});
