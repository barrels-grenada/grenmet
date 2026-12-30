// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const readInvitationAction = vi.hoisted(() => vi.fn());
const emailCodeAction = vi.hoisted(() => vi.fn());
vi.mock("./actions", () => ({ readInvitationAction }));
vi.mock("@/app/code/actions", () => ({ emailCodeAction }));
vi.mock("@/lib/env", () => ({ env: {} }));

import { Invited } from "./invited";

const TOKEN = "t".repeat(64);
const INVITATION = {
  department_name: "Front desk",
  email: "kim@example.com",
  invited_by: "Marlon Pierre",
  job: "Shift supervisor",
  organisation_name: "Harbour Hotel",
};
const STILL_GOOD = /still good/u;

beforeEach(() => {
  window.sessionStorage.clear();
  window.history.replaceState(null, "", `/invited#token=${TOKEN}`);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it("says who invited the person, where, as what and what they will see", async () => {
  readInvitationAction.mockResolvedValue({
    invitation: INVITATION,
    status: "ok",
  });
  const { container } = render(<Invited />);

  expect(
    await screen.findByRole("heading", { name: "Harbour Hotel invited you" })
  ).toBeInTheDocument();
  expect(readInvitationAction).toHaveBeenCalledWith(TOKEN);
  expect(
    screen.getByText("Marlon Pierre added you as Shift supervisor, Front desk.")
  ).toBeInTheDocument();
  expect(
    screen.getByRole("heading", { name: "Harbour Hotel will see" })
  ).toBeInTheDocument();
  expect(screen.getByText("Step 1 of 4")).toBeInTheDocument();
  // The address is the invitation's: there is no field to change it in.
  expect(screen.queryByLabelText("Email address")).toBeNull();
  expect(container.querySelector('input[name="email"]')).toHaveValue(
    "kim@example.com"
  );
});

/** How the browser says this page was opened. */
function openedBy(type: "navigate" | "reload") {
  vi.spyOn(window.performance, "getEntriesByType").mockReturnValue([
    { type } as PerformanceNavigationTiming,
  ]);
}

it("takes the token out of the address, with a state the router listens to", async () => {
  readInvitationAction.mockResolvedValue({
    invitation: INVITATION,
    status: "ok",
  });
  const replaceState = vi.spyOn(window.history, "replaceState");
  render(<Invited />);
  await screen.findByRole("heading", { name: "Harbour Hotel invited you" });
  expect(window.location.href).not.toContain(TOKEN);
  expect(replaceState).toHaveBeenCalledExactlyOnceWith(null, "", "/invited");
});

it("still opens after a reload", async () => {
  readInvitationAction.mockResolvedValue({
    invitation: INVITATION,
    status: "ok",
  });
  window.history.replaceState(null, "", "/invited");
  window.sessionStorage.setItem("staff-invitation", TOKEN);
  openedBy("reload");
  // Development runs every effect twice; the second one must not lose the token.
  render(
    <StrictMode>
      <Invited />
    </StrictMode>
  );
  await screen.findByRole("heading", { name: "Harbour Hotel invited you" });
  expect(readInvitationAction).toHaveBeenLastCalledWith(TOKEN);
  expect(window.sessionStorage.getItem("staff-invitation")).toBe(TOKEN);
});

it("forgets the invitation when the page is opened again without a link", async () => {
  readInvitationAction.mockResolvedValue({ status: "ended" });
  window.history.replaceState(null, "", "/invited");
  window.sessionStorage.setItem("staff-invitation", TOKEN);
  openedBy("navigate");
  render(<Invited />);
  await screen.findByRole("heading", { name: "This invitation has ended" });
  expect(readInvitationAction).toHaveBeenCalledWith("");
  expect(window.sessionStorage.getItem("staff-invitation")).toBeNull();
});

it("forgets the invitation when the person goes to another page", async () => {
  readInvitationAction.mockResolvedValue({
    invitation: INVITATION,
    status: "ok",
  });
  const page = render(<Invited />);
  await screen.findByRole("heading", { name: "Harbour Hotel invited you" });
  expect(window.sessionStorage.getItem("staff-invitation")).toBe(TOKEN);
  page.unmount();
  expect(window.sessionStorage.getItem("staff-invitation")).toBeNull();
});

it("opens the newest link, not the one kept in the tab", async () => {
  readInvitationAction.mockResolvedValue({ status: "ended" });
  window.sessionStorage.setItem("staff-invitation", "o".repeat(64));
  render(<Invited />);
  await screen.findByRole("heading", { name: "This invitation has ended" });
  expect(readInvitationAction).toHaveBeenCalledWith(TOKEN);
});

it("sends the code to the invited address and goes on to step 2", async () => {
  readInvitationAction.mockResolvedValue({
    invitation: INVITATION,
    status: "ok",
  });
  emailCodeAction.mockResolvedValue({
    email: "kim@example.com",
    error: null,
    step: "code",
  });
  render(<Invited />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Continue as kim@example.com" })
  );

  expect(await screen.findByText("Step 2 of 4")).toBeInTheDocument();
  const sent = emailCodeAction.mock.calls[0]?.[1] as FormData;
  expect(sent.get("email")).toBe("kim@example.com");
  expect(sent.get("returnTo")).toBe("/invited/start");
});

it("leaves out what nobody filled in", async () => {
  readInvitationAction.mockResolvedValue({
    invitation: {
      email: "kim@example.com",
      organisation_name: "Harbour Hotel",
    },
    status: "ok",
  });
  render(<Invited />);
  expect(
    await screen.findByText("An administrator added you.")
  ).toBeInTheDocument();
});

it("lets the person of an ended invitation sign in all the same", async () => {
  readInvitationAction.mockResolvedValue({ status: "ended" });
  render(<Invited />);
  expect(
    await screen.findByRole("heading", { name: "This invitation has ended" })
  ).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
    "href",
    "/?ask=1&returnTo=%2Finvited%2Fstart"
  );
});

it("does not call a failed read an ended invitation, and tries again", async () => {
  readInvitationAction
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ invitation: INVITATION, status: "ok" });
  render(<Invited />);
  expect(await screen.findByText(STILL_GOOD)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(
    await screen.findByRole("heading", { name: "Harbour Hotel invited you" })
  ).toBeInTheDocument();
  expect(readInvitationAction).toHaveBeenLastCalledWith(TOKEN);
});
