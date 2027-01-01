// SharedHeader lives in @barrelsgd/ui; its component tests run here because
// this app has the jsdom and Testing Library setup (packages/ui has neither).
import { SharedHeader } from "@barrelsgd/ui/components/shared-header";
import { BARRELS_CASK_PATHS } from "@barrelsgd/ui/lib/shared-header";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

const ACCOUNT_MENU = /^Account menu for/u;
const HEX_COLOUR = /#[0-9a-f]{3,6}\b/iu;

describe("SharedHeader", () => {
  it("signed in: shows the grid and the avatar, no Sign in link", () => {
    render(
      <SharedHeader
        account={<button type="button">Account menu for EW Ella Wells</button>}
        apps={<button type="button">Barrels apps</button>}
        brand={{ kind: "account" }}
        signInHref="/signin"
      />
    );
    expect(
      screen.getByRole("link", { name: "Barrels account" }).getAttribute("href")
    ).toBe("/");
    expect(screen.getByRole("button", { name: "Barrels apps" })).toBeTruthy();
    expect(screen.getByRole("button", { name: ACCOUNT_MENU })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Sign in" })).toBeNull();
  });

  it("signed out: shows a Sign in link in place of the avatar", () => {
    render(
      <SharedHeader
        apps={<button type="button">Barrels apps</button>}
        brand={{ kind: "barrels" }}
        signInHref="https://account.test"
      />
    );
    expect(
      screen.getByRole("link", { name: "Sign in" }).getAttribute("href")
    ).toBe("https://account.test");
    expect(screen.getByRole("link", { name: "Barrels" })).toBeTruthy();
  });

  it("an app shows its own name with from Barrels", () => {
    render(<SharedHeader brand={{ appName: "Bookings", kind: "app" }} />);
    expect(screen.getByText("Bookings")).toBeTruthy();
    expect(screen.getByText("from Barrels")).toBeTruthy();
    expect(screen.queryByText("Barrels Bookings")).toBeNull();
  });

  it("uses tokens only, so it follows the device theme", () => {
    const { container } = render(<SharedHeader brand={{ kind: "account" }} />);
    // The cask keeps its own colours in both themes. Its fills are compared with
    // the Barrels tokens in apps/web/barrels/site.test.mjs.
    const caskFills = [...container.querySelectorAll("svg g path")].map(
      (path) => path.getAttribute("fill")
    );
    expect(caskFills).toEqual(BARRELS_CASK_PATHS.map(({ fill }) => fill));
    for (const path of container.querySelectorAll("svg g path")) path.remove();
    expect(container.innerHTML).not.toMatch(HEX_COLOUR);
  });
});
