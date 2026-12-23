import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { GovernancePage } from "./governance-page";

function show(ui: React.ReactElement) {
  render(
    <QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>
  );
}

describe("GovernancePage", () => {
  it("links to the admin console and no longer offers roles or access reviews", () => {
    show(
      <GovernancePage
        accessReviewsHref="https://admin.barrels.gd/access-reviews"
        rolesHref="https://admin.barrels.gd/roles"
      />
    );
    expect(screen.getByRole("link", { name: "Open roles" })).toHaveAttribute(
      "href",
      "https://admin.barrels.gd/roles"
    );
    expect(
      screen.getByRole("link", { name: "Open access reviews" })
    ).toHaveAttribute("href", "https://admin.barrels.gd/access-reviews");
    expect(screen.queryByRole("tab", { name: "Roles" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Access reviews" })).toBeNull();
    expect(screen.getByRole("tab", { name: "Permission sets" })).toBeTruthy();
  });

  it("links to staff accounts only for a person who may open them", () => {
    show(<GovernancePage staffAccounts />);
    expect(
      screen.getByRole("heading", { name: "Organisation settings" })
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Staff accounts" })
    ).toHaveAttribute("href", "/users");
    cleanup();
    show(<GovernancePage />);
    expect(screen.queryByRole("link", { name: "Staff accounts" })).toBeNull();
  });

  it("shows the notice without links off the deployed hosts", () => {
    show(<GovernancePage />);
    expect(screen.getByRole("status")).toHaveTextContent("have moved");
    expect(screen.queryByRole("link")).toBeNull();
  });
});
