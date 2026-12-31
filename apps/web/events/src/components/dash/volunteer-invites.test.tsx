import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SIGN_IN_REQUIRED } from "@/data/action-result";

const createVolunteerInvite = vi.fn();
const revokeVolunteerInvite = vi.fn();
const listVolunteerInvites = vi.fn();
const goToSignIn = vi.fn();

vi.mock("@/data/volunteer-actions", () => ({
  createVolunteerInvite: (...a: unknown[]) => createVolunteerInvite(...a),
  revokeVolunteerInvite: (...a: unknown[]) => revokeVolunteerInvite(...a),
  listVolunteerInvites: (...a: unknown[]) => listVolunteerInvites(...a),
}));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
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
const COULDNT_LOAD = /Couldn't load the volunteer links/u;
const MAYBE_MADE = /may have been made/u;
const EVENT_ENDED = /event has ended/u;
const OPEN_PHONE = /Open on a phone/u;
const NOT_OPENED = /Not opened yet/u;
const REVOKE = { name: /^Revoke link made/u };
const MAKE = { name: "Make a volunteer link" };
const FAR_FUTURE = "2999-01-01T00:00:00Z";

function row(id: string, over: Record<string, unknown> = {}) {
  return {
    inviteId: id,
    createdAt: "2026-12-20T00:00:00Z",
    bound: false,
    openBy: FAR_FUTURE,
    accessUntil: FAR_FUTURE,
    revoked: false,
    ...over,
  };
}

function made(id: string) {
  return {
    ok: true,
    invite: {
      inviteId: id,
      inviteLink: LINK.concat(id),
      openBy: FAR_FUTURE,
      accessUntil: FAR_FUTURE,
    },
  };
}

function lists(...rows: unknown[]) {
  listVolunteerInvites.mockResolvedValue({
    ok: true,
    canInvite: true,
    invites: rows,
  });
}

function show() {
  render(<VolunteerInvites listingId={LISTING} returnTo={RETURN_TO} />);
}

beforeEach(() => {
  vi.clearAllMocks();
  lists();
});

describe("VolunteerInvites", () => {
  it("hides the make button once the event is over but still lists links", async () => {
    listVolunteerInvites.mockResolvedValue({
      ok: true,
      canInvite: false,
      invites: [row("a1")],
    });
    show();
    expect(await screen.findAllByRole("button", REVOKE)).toHaveLength(1);
    expect(screen.queryByRole("button", MAKE)).toBeNull();
    expect(screen.getByText(EVENT_ENDED)).toBeInTheDocument();
  });

  it("reloads the list after a refused create so the button hides once the event ended", async () => {
    createVolunteerInvite.mockResolvedValue({
      ok: false,
      error: "This event has ended, so no new volunteer links can be made.",
    });
    show();
    await waitFor(() => expect(listVolunteerInvites).toHaveBeenCalledTimes(1));
    listVolunteerInvites.mockResolvedValue({
      ok: true,
      canInvite: false,
      invites: [],
    });
    fireEvent.click(screen.getByRole("button", MAKE));

    await waitFor(() => expect(screen.queryByRole("button", MAKE)).toBeNull());
    expect(listVolunteerInvites).toHaveBeenCalledTimes(2);
  });

  it("lists links from the API on load, hiding revoked and ended ones", async () => {
    lists(
      row("a1"),
      row("a2", { bound: true }),
      row("a3", { revoked: true }),
      row("a4", { accessUntil: "2020-01-01T00:00:00Z" }),
      row("a5", { openBy: "2020-01-01T00:00:00Z" })
    );
    show();
    expect(await screen.findAllByRole("button", REVOKE)).toHaveLength(2);
    expect(screen.getByText(OPEN_PHONE)).toBeInTheDocument();
    expect(screen.getByText(NOT_OPENED)).toBeInTheDocument();
  });

  it("shows the new link once with copy, then lists it from the API", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    createVolunteerInvite.mockResolvedValue(made("a1"));
    show();
    lists(row("a1"));
    fireEvent.click(screen.getByRole("button", MAKE));

    expect(await screen.findByText(LINK.concat("a1"))).toBeInTheDocument();
    expect(createVolunteerInvite).toHaveBeenCalledWith(LISTING);
    fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(LINK.concat("a1"))
    );
    expect(await screen.findAllByRole("button", REVOKE)).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByText(LINK.concat("a1"))).toBeNull();
    expect(screen.getAllByRole("button", REVOKE)).toHaveLength(1);
  });

  it("revokes in one tap and removes the row", async () => {
    lists(row("a1"));
    revokeVolunteerInvite.mockResolvedValue({ ok: true });
    show();
    fireEvent.click(await screen.findByRole("button", REVOKE));

    await waitFor(() =>
      expect(screen.queryByRole("button", REVOKE)).toBeNull()
    );
    expect(revokeVolunteerInvite).toHaveBeenCalledWith(LISTING, "a1");
  });

  it("keeps the row and says why when a revoke fails", async () => {
    lists(row("a1"));
    revokeVolunteerInvite.mockResolvedValue({
      ok: false,
      error: "Couldn't take the link back. Try again.",
    });
    show();
    fireEvent.click(await screen.findByRole("button", REVOKE));

    expect(await screen.findByRole("alert")).toHaveTextContent(TAKE_BACK);
    expect(screen.getByRole("button", REVOKE)).toBeTruthy();
  });

  describe("when a call gets no answer", () => {
    const lost = new TypeError("Failed");

    it("says that the list could not be loaded", async () => {
      listVolunteerInvites.mockRejectedValue(lost);
      show();
      expect(await screen.findByRole("alert")).toHaveTextContent(COULDNT_LOAD);
    });

    it("re-enables make, says a link may exist and reads the list again", async () => {
      createVolunteerInvite.mockRejectedValue(lost);
      show();
      await waitFor(() =>
        expect(listVolunteerInvites).toHaveBeenCalledTimes(1)
      );
      lists(row("a1"));
      fireEvent.click(screen.getByRole("button", MAKE));

      expect(await screen.findByRole("alert")).toHaveTextContent(MAYBE_MADE);
      expect(screen.getByRole("button", MAKE)).toBeEnabled();
      expect(await screen.findAllByRole("button", REVOKE)).toHaveLength(1);
    });

    it("keeps the first reason when the list cannot be read either", async () => {
      createVolunteerInvite.mockRejectedValue(lost);
      show();
      await waitFor(() =>
        expect(listVolunteerInvites).toHaveBeenCalledTimes(1)
      );
      listVolunteerInvites.mockRejectedValue(lost);
      fireEvent.click(screen.getByRole("button", MAKE));

      await waitFor(() =>
        expect(listVolunteerInvites).toHaveBeenCalledTimes(2)
      );
      expect(await screen.findByRole("alert")).toHaveTextContent(MAYBE_MADE);
    });

    it("re-enables revoke, keeps the row and says why", async () => {
      lists(row("a1"));
      revokeVolunteerInvite.mockRejectedValue(lost);
      show();
      fireEvent.click(await screen.findByRole("button", REVOKE));

      expect(await screen.findByRole("alert")).toHaveTextContent(TAKE_BACK);
      expect(screen.getByRole("button", REVOKE)).toBeEnabled();
    });
  });

  it("removes the controls on a 403 from the list", async () => {
    listVolunteerInvites.mockResolvedValue({
      ok: false,
      error: "Your role here can't open Scan.",
      forbidden: true,
    });
    show();
    await waitFor(() => expect(screen.queryByRole("button", MAKE)).toBeNull());
  });

  it("removes the controls on a 403 from make", async () => {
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
