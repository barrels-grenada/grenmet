// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const requireSession = vi.hoisted(() => vi.fn());
vi.mock("@/components/account-page", () => ({
  AccountPage: ({
    children,
    title,
  }: {
    children: React.ReactNode;
    title: string;
  }) => (
    <main>
      <h1>{title}</h1>
      {children}
    </main>
  ),
}));
vi.mock("@/lib/session", () => ({
  requireSession,
}));
const restoreDays = vi.hoisted(() => vi.fn());
vi.mock("@/lib/deletion-terms", () => ({ restoreDays }));
vi.mock("./delete-account-form", () => ({
  // Keeps what it was first given, as the typed word is kept.
  DeleteAccountForm: (props: { account: string; email: string }) => {
    const [first] = useState(props);
    return (
      <form aria-label="Delete form">
        {first.account} {first.email}
      </form>
    );
  },
}));

import { ReauthNotice } from "@/components/reauth-notice";
import DeleteAccountPage from "./page";

const EVERY_SIGN_IN = /Every sign-in on every device/u;
const ANONYMOUS_RECORD = /anonymous record/u;
const UNLESS_ERASED = /unless you ask below/u;
const THIRTY_DAYS = /For 30 days you can bring it back/u;
const ENDS_TODAY = /ends today and does not come back by itself/u;
const OFFERS_COPY = /Want a copy first\?/u;

const signedIn = (name: string) =>
  requireSession.mockResolvedValue({
    accessToken: "token",
    email: `${name}@example.com`,
    userId: `${name}-id`,
  });

beforeEach(() => {
  signedIn("ann");
  restoreDays.mockResolvedValue(0);
});

describe("DeleteAccountPage", () => {
  it("gives each account a form of its own", async () => {
    const page = () => DeleteAccountPage({ searchParams: Promise.resolve({}) });
    const { rerender } = render(await page());
    const form = () => screen.getByRole("form", { name: "Delete form" });
    expect(form()).toHaveTextContent("ann-id ann@example.com");
    signedIn("ben");
    rerender(await page());
    expect(form()).toHaveTextContent("ben-id ben@example.com");
  });

  it("explains what is removed and what is kept before the form", async () => {
    render(await DeleteAccountPage({ searchParams: Promise.resolve({}) }));
    expect(
      screen.getByRole("heading", { level: 1, name: "Delete my account" })
    ).toBeInTheDocument();
    const removed = screen.getByRole("region", { name: "What is removed" });
    expect(within(removed).getAllByRole("listitem").length).toBeGreaterThan(0);
    expect(within(removed).getByText(EVERY_SIGN_IN)).toBeInTheDocument();
    const kept = screen.getByRole("region", { name: "What is kept" });
    expect(within(kept).getByText(ANONYMOUS_RECORD)).toBeInTheDocument();
    expect(within(kept).getByText(UNLESS_ERASED)).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Change your notification preferences" })
    ).toHaveAttribute("href", "/notifications");
    expect(
      screen.getByRole("form", { name: "Delete form" })
    ).toBeInTheDocument();
  });

  it("says nothing of restoring while deleting wipes at once", async () => {
    render(await DeleteAccountPage({ searchParams: Promise.resolve({}) }));
    expect(
      screen.queryByRole("region", { name: "What happens first" })
    ).not.toBeInTheDocument();
  });

  it("tells the days, what ends today and what goes after them (#5140)", async () => {
    restoreDays.mockResolvedValue(30);
    render(await DeleteAccountPage({ searchParams: Promise.resolve({}) }));
    expect(restoreDays).toHaveBeenCalledWith("token");
    const first = screen.getByRole("region", { name: "What happens first" });
    expect(within(first).getByText(THIRTY_DAYS)).toBeInTheDocument();
    expect(within(first).getByText(ENDS_TODAY)).toBeInTheDocument();
    expect(
      screen.getByRole("region", { name: "What is removed after 30 days" })
    ).toBeInTheDocument();
  });

  it("says the sign-out everywhere failed after a failed fresh sign-in", async () => {
    render(
      await DeleteAccountPage({
        searchParams: Promise.resolve({ notice: "sign-out-failed" }),
      })
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not sign you out everywhere. Try again."
    );
  });

  it("renders the notice exactly as the shared ReauthNotice does", async () => {
    const { container } = render(
      await DeleteAccountPage({
        searchParams: Promise.resolve({ notice: "sign-out-failed" }),
      })
    );
    const shared = render(<ReauthNotice value="sign-out-failed" />);
    expect(container.querySelector('[role="alert"]')?.outerHTML).toBe(
      shared.container.innerHTML
    );
  });

  it("shows nothing for an unknown notice", async () => {
    render(
      await DeleteAccountPage({
        searchParams: Promise.resolve({ notice: "constructor" }),
      })
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("offers a copy first, from above the form (#2921)", async () => {
    render(await DeleteAccountPage({ searchParams: Promise.resolve({}) }));
    expect(
      screen.getByRole("link", { name: "Download your data" })
    ).toHaveAttribute("href", "/your-data");
    expect(screen.getByText(OFFERS_COPY)).toBeInTheDocument();
  });
});
