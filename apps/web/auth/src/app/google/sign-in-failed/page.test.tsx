// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import GoogleSignInFailedPage from "./page";

async function renderReason(reason: string | string[] | undefined) {
  const ui = await GoogleSignInFailedPage({
    searchParams: Promise.resolve({ reason }),
  });
  render(ui);
}

const IMG_TEXT = /<img/u;

const ACTION_LABELS = [
  "Create an account with email",
  "Sign in with email",
  "Try Google again",
  "Start Google sign-in again",
  "Restore your account",
  "Use another account",
];

/** The action buttons in order, leaving out the shell's header and support links. */
function actionLabels(): string[] {
  return within(screen.getByRole("main"))
    .getAllByRole("link")
    .map((link) => link.textContent ?? "")
    .filter((label) => ACTION_LABELS.includes(label));
}

describe("Google sign-in failed page", () => {
  it("explains a missing account and puts create first", async () => {
    await renderReason("no-account");
    expect(
      screen.getByRole("heading", {
        name: "No active Barrels account matches that Google email",
      })
    ).toBeInTheDocument();
    expect(actionLabels()).toEqual([
      "Create an account with email",
      "Sign in with email",
      "Try Google again",
    ]);
  });

  it("offers try-again first for any other failure", async () => {
    await renderReason("failed");
    expect(
      screen.getByRole("heading", { name: "Google sign-in did not complete" })
    ).toBeInTheDocument();
    expect(actionLabels()).toEqual([
      "Try Google again",
      "Sign in with email",
      "Create an account with email",
    ]);
  });

  it("links each action to the right place", async () => {
    await renderReason("no-account");
    expect(
      screen.getByRole("link", { name: "Create an account with email" })
    ).toHaveAttribute("href", "/?ask=1");
    expect(
      screen.getByRole("link", { name: "Sign in with email" })
    ).toHaveAttribute("href", "/?ask=1");
    expect(
      screen.getByRole("link", { name: "Try Google again" })
    ).toHaveAttribute("href", "/google/start");
  });

  it.each([
    [
      "cancelled",
      "You cancelled Google sign-in",
      "You cancelled Google sign-in. Nothing changed.",
      ["Start Google sign-in again", "Sign in with email"],
    ],
    [
      "expired",
      "That Google sign-in expired",
      "That Google sign-in expired, or started in another browser. Start again from this browser.",
      ["Start Google sign-in again", "Sign in with email"],
    ],
    [
      "domain",
      "Google can't confirm your organisation",
      "Google can't confirm that this email belongs to your organisation. Sign in with your email instead.",
      ["Sign in with email"],
    ],
    [
      "mismatch",
      "That Google email doesn't match",
      "That Google email doesn't match your Barrels account.",
      ["Sign in with email"],
    ],
  ])(
    "explains %s in plain text with the right first button",
    async (reason, title, body, labels) => {
      await renderReason(reason);
      expect(screen.getByRole("heading", { name: title })).toBeInTheDocument();
      expect(screen.getByText(body)).toBeInTheDocument();
      expect(actionLabels()).toEqual(labels);
    }
  );

  it("offers the way back for a closed account", async () => {
    await renderReason("closed");
    expect(
      screen.getByRole("heading", { name: "This account is closed" })
    ).toBeInTheDocument();
    expect(actionLabels()).toEqual([
      "Restore your account",
      "Use another account",
    ]);
    expect(
      screen.getByRole("link", { name: "Restore your account" })
    ).toHaveAttribute("href", "/restore");
  });

  it("falls back to the generic page for an unknown or repeated reason", async () => {
    await renderReason(["<img src=x>", "no-account"]);
    expect(
      screen.getByRole("heading", { name: "Google sign-in did not complete" })
    ).toBeInTheDocument();
    expect(screen.queryByText(IMG_TEXT)).toBeNull();
  });

  it("falls back to the generic page when there is no reason", async () => {
    await renderReason(undefined);
    expect(
      screen.getByRole("heading", { name: "Google sign-in did not complete" })
    ).toBeInTheDocument();
  });
});
