// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/server", () => ({ connection: () => Promise.resolve() }));
vi.mock("@/lib/auth-links", () => ({
  authPageUrl: (path: string) => `https://auth.example${path}`,
}));

import AccountDeletedPage from "./page";

const FINAL_DATE = /^30 January 2027 at 10:30/u;
const SIGNED_OUT = /signed out on every device/u;

describe("AccountDeletedPage", () => {
  it("confirms the deletion without reading any session", async () => {
    render(await AccountDeletedPage({ searchParams: Promise.resolve({}) }));
    expect(
      screen.getByRole("heading", { level: 1, name: "Your account is deleted" })
    ).toBeInTheDocument();
    expect(screen.getByText(SIGNED_OUT)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to Barrels" })).toHaveAttribute(
      "href",
      "https://barrels.gd"
    );
  });

  it("says closed, the final date in Grenada time and the way back", async () => {
    render(
      await AccountDeletedPage({
        searchParams: Promise.resolve({ until: "2027-01-31T02:30:00Z" }),
      })
    );
    expect(
      screen.getByRole("heading", { level: 1, name: "Your account is closed" })
    ).toBeInTheDocument();
    expect(screen.getByText(FINAL_DATE)).toBeInTheDocument();
    expect(
      screen.getByRole("link", {
        name: "Restore my account or download my data",
      })
    ).toHaveAttribute("href", "https://auth.example/restore");
  });

  it("ignores a final date that is not a date", async () => {
    render(
      await AccountDeletedPage({
        searchParams: Promise.resolve({ until: "<b>soon</b>" }),
      })
    );
    expect(
      screen.getByRole("heading", { level: 1, name: "Your account is deleted" })
    ).toBeInTheDocument();
    expect(screen.queryByText("soon")).not.toBeInTheDocument();
  });
});
