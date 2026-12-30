// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, expect, it, vi } from "vitest";

const activateAccount = vi.hoisted(() => vi.fn());
vi.mock("./actions", () => ({ activateAccount }));

import { ActivationForm } from "./activation-form";

const EXPIRES_TEXT = /works once, for 24 hours/u;
const FIFTEEN_TEXT = /At least 15 characters/u;
const STAFF_TEXT = /administrator has confirmed your identity/u;
afterEach(cleanup);
it("reads the fragment without sending the secret in the page URL and removes it from history", async () => {
  window.history.replaceState(
    null,
    "",
    "/activate#token=private-onboarding-token"
  );
  render(
    <StrictMode>
      <ActivationForm />
    </StrictMode>
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Activate account" })
    ).toBeInTheDocument()
  );
  expect(window.location.hash).toBe("");
  expect(document.querySelector('input[name="token"]')).toHaveValue(
    "private-onboarding-token"
  );
  expect(screen.getByLabelText("Your password")).toHaveAttribute(
    "autocomplete",
    "new-password"
  );
});
it("explains missing activation links", async () => {
  window.history.replaceState(null, "", "/activate");
  render(
    <StrictMode>
      <ActivationForm />
    </StrictMode>
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "complete activation link"
  );
  expect(
    screen.queryByRole("button", { name: "Activate account" })
  ).not.toBeInTheDocument();
});

it("gives a sign-in setup link its own plain wording", async () => {
  window.history.replaceState(
    null,
    "",
    "/activate#token=private-setup-token&purpose=sign-in-setup"
  );
  render(
    <StrictMode>
      <ActivationForm />
    </StrictMode>
  );
  expect(
    await screen.findByRole("button", { name: "Save password" })
  ).toBeInTheDocument();
  expect(
    screen.getByRole("heading", { name: "Choose your password" })
  ).toBeInTheDocument();
  expect(screen.getByText(EXPIRES_TEXT)).toBeInTheDocument();
  expect(screen.getByText(FIFTEEN_TEXT)).toBeInTheDocument();
  expect(screen.getByLabelText("Your password")).toHaveAttribute(
    "minlength",
    "15"
  );
  expect(
    screen.queryByRole("button", { name: "Activate account" })
  ).not.toBeInTheDocument();
  expect(screen.queryByText(STAFF_TEXT)).not.toBeInTheDocument();
});

it("goes on to the person's work once the password is saved", async () => {
  activateAccount.mockResolvedValueOnce({ done: true, message: "" });
  window.history.replaceState(
    null,
    "",
    "/activate#token=private-setup-token&purpose=sign-in-setup"
  );
  render(<ActivationForm />);
  fireEvent.change(await screen.findByLabelText("Your password"), {
    target: { value: "three small blue boats" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save password" }));

  expect(
    await screen.findByRole("heading", { name: "Password saved" })
  ).toBeInTheDocument();
  expect(screen.queryByLabelText("Your password")).toBeNull();
  const href = screen
    .getByRole("link", { name: "Sign in" })
    .getAttribute("href");
  const query = new URL(href ?? "", "https://auth.test").searchParams;
  expect(query.get("returnTo")).toBe("/invited/start");
  expect(query.get("method")).toBe("password");
});
