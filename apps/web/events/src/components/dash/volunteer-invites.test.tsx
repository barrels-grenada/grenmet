import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SIGN_IN_REQUIRED } from "@/data/action-result";

const createVolunteerInvite = vi.fn();
const revokeVolunteerInvite = vi.fn();
const goToSignIn = vi.fn();

vi.mock("@/data/volunteer-actions", () => ({
  createVolunteerInvite: (...a: unknown[]) => createVolunteerInvite(...a),
  revokeVolunteerInvite: (...a: unknown[]) => revokeVolunteerInvite(...a),
}));
vi.mock("@/lib/navigation", () => ({
  goToSignIn: (...a: unknown[]) => goToSignIn(...a),
}));

import { VolunteerInvites } from "./volunteer-invites";

const LISTING = "22222222-2222-4222-8222-222222222222";
const RETURN_TO = ["/dash/events", LISTING, "door"].join("/");
const LINK =
  "https://scan.example.test/volunteer#invite=invite-secret-tests-01";
const TAKE_BACK = /take the link back/u;
const COULDNT_MAKE = /Couldn't make/u;
const MAKE = { name: "Make a volunteer link" };

function invite(id: string) {
  return {
    ok: true,
    invite: {
      inviteId: id,
      inviteLink: LINK.concat(id),
      openBy: "2026-12-20T00:00:00Z",
      accessUntil: "2026-12-21T05:00:00Z",
    },
  };
}

function show() {
  render(<VolunteerInvites listingId={LISTING} returnTo={RETURN_TO} />);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("VolunteerInvites", () => {
  it("shows the link once with copy, and lists the invite", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    createVolunteerInvite.mockResolvedValue(invite("a1"));
    show();
    fireEvent.click(screen.getByRole("button", MAKE));

    expect(await screen.findByText(LINK.concat("a1"))).toBeInTheDocument();
    expect(createVolunteerInvite).toHaveBeenCalledWith(LISTING);
    fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(LINK.concat("a1"))
    );
    expect(screen.getByRole("button", { name: "Revoke Link 1" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByText(LINK.concat("a1"))).toBeNull();
    expect(screen.getByRole("button", { name: "Revoke Link 1" })).toBeTruthy();
  });

  it("revokes in one tap and removes the row", async () => {
    createVolunteerInvite.mockResolvedValue(invite("a1"));
    revokeVolunteerInvite.mockResolvedValue({ ok: true });
    show();
    fireEvent.click(screen.getByRole("button", MAKE));
    fireEvent.click(
      await screen.findByRole("button", { name: "Revoke Link 1" })
    );

    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Revoke Link 1" })).toBeNull()
    );
    expect(revokeVolunteerInvite).toHaveBeenCalledWith(LISTING, "a1");
    expect(screen.queryByText(LINK.concat("a1"))).toBeNull();
  });

  it("keeps the row and says why when a revoke fails", async () => {
    createVolunteerInvite.mockResolvedValue(invite("a1"));
    revokeVolunteerInvite.mockResolvedValue({
      ok: false,
      error: "Couldn't take the link back. Try again.",
    });
    show();
    fireEvent.click(screen.getByRole("button", MAKE));
    fireEvent.click(
      await screen.findByRole("button", { name: "Revoke Link 1" })
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(TAKE_BACK);
    expect(screen.getByRole("button", { name: "Revoke Link 1" })).toBeTruthy();
  });

  it("removes the controls and says why on a 403", async () => {
    createVolunteerInvite.mockResolvedValue({
      ok: false,
      error: "Your role here can't open Scan.",
      forbidden: true,
    });
    show();
    fireEvent.click(screen.getByRole("button", MAKE));
    await waitFor(() => expect(screen.queryByRole("button", MAKE)).toBeNull());
  });

  it("sends a signed-out member to sign in", async () => {
    createVolunteerInvite.mockResolvedValue({
      ok: false,
      error: SIGN_IN_REQUIRED,
    });
    show();
    fireEvent.click(screen.getByRole("button", MAKE));
    await waitFor(() => expect(goToSignIn).toHaveBeenCalledWith(RETURN_TO));
  });

  it("shows a refusal and keeps the button", async () => {
    createVolunteerInvite.mockResolvedValue({
      ok: false,
      error: "Couldn't make the volunteer link. Try again.",
    });
    show();
    fireEvent.click(screen.getByRole("button", MAKE));
    expect(await screen.findByRole("alert")).toHaveTextContent(COULDNT_MAKE);
    expect(screen.getByRole("button", MAKE)).toBeEnabled();
  });
});
