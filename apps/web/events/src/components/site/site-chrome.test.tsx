import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Profile } from "@/domain/types";
import { SiteHeader } from "./site-chrome";

// Renders next/link as a plain anchor tagged with a marker, so a test can tell
// a client-routed link from a full-page one.
vi.mock("next/link", () => ({
  default: ({
    children,
    ...props
  }: { children: React.ReactNode } & React.ComponentProps<"a">) => (
    <a data-next-link="" {...props}>
      {children}
    </a>
  ),
}));
vi.mock("@/env", () => ({ env: { AUTH_APP_URL: "https://auth.test" } }));
vi.mock("next/navigation", () => ({ usePathname: () => "/" }));
vi.mock("./nav-link", () => ({
  BottomNav: () => null,
  HeaderNav: () => null,
  MobileNav: () => null,
}));
vi.mock("@barrelsgd/ui/components/consent-prompt", () => ({
  PrivacyChoicesButton: () => null,
}));

const GUEST: Profile = {
  id: "anonymous",
  handle: "",
  name: "Guest",
  headline: "",
  bio: "",
  parish: "st-george",
  interests: [],
  intents: [],
  visibility: "public",
};

describe("events site header", () => {
  it("sends signed-out visitors to sign-in with a full-page link", () => {
    render(<SiteHeader viewer={GUEST} />);

    const signIn = screen.getByRole("link", { name: "Sign in" });
    expect(signIn.getAttribute("href")).toBe("/sign-in");
    // A client-routed link would fetch /sign-in as RSC, and that redirect
    // crosses to the account host, which fails connect-src.
    expect(signIn.hasAttribute("data-next-link")).toBe(false);
  });

  it("does not offer sign-in to a signed-in member", () => {
    render(<SiteHeader viewer={{ ...GUEST, id: "member-1", name: "Ann" }} />);

    expect(screen.queryByRole("link", { name: "Sign in" })).toBeNull();
  });

  it("gives a member the shared account menu, with their plans and Sign out", async () => {
    render(
      <SiteHeader
        account={{ email: "ann@example.test", userId: "ann" }}
        viewer={{ ...GUEST, id: "member-1", name: "Ann" }}
      />
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Account menu for Ann" })
    );

    expect(await screen.findByText("ann@example.test")).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "My plans" })).toHaveAttribute(
      "href",
      "/me"
    );
    expect(
      screen.getByRole("menuitem", { name: "Manage your Barrels account" })
    ).toBeInTheDocument();
    const form = screen
      .getByRole("menuitem", { name: "Sign out" })
      .closest("form");
    expect(form).toHaveAttribute("action", "/auth/logout");
    expect(form).toHaveFormValues({ account: "ann" });
  });
});
