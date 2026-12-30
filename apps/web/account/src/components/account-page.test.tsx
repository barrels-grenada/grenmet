import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const requireSession = vi.hoisted(() => vi.fn());
const getPhoto = vi.hoisted(() => vi.fn());
const reportError = vi.hoisted(() => vi.fn());

vi.mock("@/lib/session", () => ({ requireSession }));
vi.mock("@/lib/profile-photo-api", () => ({ getMyProfilePhotoOnce: getPhoto }));
vi.mock("@/lib/report-error", () => ({ reportError }));
vi.mock("@/components/account-shell", () => ({
  AccountShell: ({
    account,
    children,
    email,
    photoSrc,
  }: {
    account: string;
    children: React.ReactNode;
    email: string;
    photoSrc: string | null;
  }) => (
    <div
      data-account={account}
      data-email={email}
      data-photo={photoSrc ?? ""}
      data-testid="shell"
    >
      {children}
    </div>
  ),
}));

import { AccountPage } from "./account-page";
import { PageAccountField } from "./page-account";

const SESSION = {
  accessToken: "tok",
  email: "a@example.com",
  name: "A",
  userId: "ann-id",
};

beforeEach(() => vi.clearAllMocks());

describe("AccountPage", () => {
  it("gives the header the person's photo, like the home page", async () => {
    requireSession.mockResolvedValue(SESSION);
    getPhoto.mockResolvedValue({ version: "v7" });
    render(
      await AccountPage({ children: "x", current: "apps", title: "Apps" })
    );
    expect(screen.getByTestId("shell").dataset.photo).toContain("v=v7");
    expect(screen.getByTestId("shell").dataset.email).toBe("a@example.com");
    expect(screen.getByTestId("shell").dataset.account).toBe("ann-id");
  });

  it("falls back to initials and reports when the photo cannot be read", async () => {
    requireSession.mockResolvedValue(SESSION);
    getPhoto.mockRejectedValue(new Error("down"));
    render(
      await AccountPage({ children: "x", current: "apps", title: "Apps" })
    );
    expect(screen.getByTestId("shell").dataset.photo).toBe("");
    expect(reportError).toHaveBeenCalledWith(
      expect.any(Error),
      "account-header-photo"
    );
  });

  it("sends a signed-out visitor to sign in instead of rendering", async () => {
    requireSession.mockRejectedValue(new Error("REDIRECT /signin"));
    await expect(
      AccountPage({ children: "x", current: "apps", title: "Apps" })
    ).rejects.toThrow("REDIRECT");
  });

  it("gives each account forms of its own, with nothing typed for another", async () => {
    getPhoto.mockResolvedValue(null);
    const page = () =>
      AccountPage({
        children: (
          <form aria-label="Form">
            <PageAccountField />
            <input aria-label="Typed" defaultValue="" name="typed" />
          </form>
        ),
        current: "apps",
        title: "Apps",
      });
    const sent = () =>
      Object.fromEntries(
        new FormData(screen.getByRole<HTMLFormElement>("form"))
      );
    requireSession.mockResolvedValue(SESSION);
    const { rerender } = render(await page());
    fireEvent.change(screen.getByLabelText("Typed"), {
      target: { value: "Ann's" },
    });
    rerender(await page());
    expect(sent()).toEqual({ account: "ann-id", typed: "Ann's" });

    requireSession.mockResolvedValue({ ...SESSION, userId: "ben-id" });
    rerender(await page());
    expect(sent()).toEqual({ account: "ben-id", typed: "" });
  });
});
