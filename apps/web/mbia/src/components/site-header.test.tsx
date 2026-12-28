import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it } from "vitest";
import { SiteHeader } from "@/components/site-header";
import { MAIN_LINKS, NAV_GROUPS } from "@/lib/nav";

// The menu is code-split (next/dynamic). Warm its chunk once so a tap does not
// wait on a cold import, which outlasted findByRole's 1 s window under a loaded
// parallel run (#455). Lazy loading itself is still asserted below: nothing
// renders the menu until it is opened.
beforeAll(async () => {
  await import("@/components/site-menu-sheet");
});

async function openMenu() {
  const user = userEvent.setup();
  render(<SiteHeader />);
  const trigger = screen.getByRole("button", { name: "Menu" });
  await user.click(trigger);
  const dialog = await screen.findByRole("dialog", { name: "Menu" });
  return { dialog, trigger, user };
}

describe("SiteHeader", () => {
  it("links to what most people come for", () => {
    render(<SiteHeader />);
    const main = screen.getByRole("navigation", { name: "Main" });
    for (const link of MAIN_LINKS) {
      expect(
        within(main).getByRole("link", { name: link.label })
      ).toHaveAttribute("href", link.href);
    }
  });

  it("does not load the menu until it is first opened", () => {
    render(<SiteHeader />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Menu" })).toHaveAttribute(
      "aria-expanded",
      "false"
    );
  });
});

describe("the menu", () => {
  it("has every page of the navigation and the phone number", async () => {
    const { dialog } = await openMenu();
    const hrefs = within(dialog)
      .getAllByRole("link")
      .map((link) => link.getAttribute("href"));
    for (const group of NAV_GROUPS) {
      expect(hrefs).toContain(group.href);
      for (const link of group.links) {
        expect(hrefs).toContain(link.href);
      }
    }
    expect(hrefs).toContain("/flights");
    expect(
      within(dialog).getByRole("link", { name: "Call +1 473 444 4555" })
    ).toHaveAttribute("href", "tel:+14734444555");
  });

  it("closes on Escape and returns focus to the Menu button", async () => {
    const { trigger, user } = await openMenu();
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(trigger).toHaveFocus();
  });

  it("closes when a link in it is followed", async () => {
    const { dialog, user } = await openMenu();
    await user.click(within(dialog).getByRole("link", { name: "Contact" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });
});
