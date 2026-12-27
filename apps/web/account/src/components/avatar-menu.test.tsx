import { fireEvent, render, screen } from "@testing-library/react";

import { describe, expect, it } from "vitest";
import { AvatarMenu } from "./avatar-menu";

describe("AvatarMenu", () => {
  it("names the trigger starting with the visible initials (#2633)", () => {
    render(
      <AvatarMenu
        account="ann"
        email="ada@example.com"
        name="Ada Lovelace"
        photoSrc={null}
      />
    );
    const trigger = screen.getByRole("button");
    const label = trigger.getAttribute("aria-label") ?? "";
    expect(label).toBe("AL, your account menu");
    expect(label).toContain(trigger.textContent?.trim() ?? "");
  });

  it("signs out of every Barrels app, not just this one", async () => {
    render(
      <AvatarMenu
        account="ann"
        email="ada@example.com"
        name="Ada Lovelace"
        photoSrc={null}
      />
    );
    fireEvent.click(screen.getByRole("button"));
    const item = await screen.findByRole("menuitem", { name: "Sign out" });
    const form = item.closest("form");
    expect(form?.getAttribute("action")).toBe("/auth/logout-all");
    expect(form?.getAttribute("method")).toBe("post");
    // Only for the person this page was drawn for.
    expect(new FormData(form as HTMLFormElement).get("account")).toBe("ann");
  });
});
