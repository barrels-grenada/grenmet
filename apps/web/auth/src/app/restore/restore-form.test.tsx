// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const restoreAction = vi.hoisted(() => vi.fn());
vi.mock("./actions", () => ({ restoreAction }));

import { RestoreForm } from "./restore-form";

const EMAIL = "ann@example.com";
const FINAL_DATE = /30 January 2027 at 10:30/u;
const CONFIRM = /Type DELETE/u;
const NOT_ME = /Somebody else did/u;

/** The code field measures itself; jsdom has no layout. */
const nothing = () => undefined;
const NoResize = vi.fn(function resizeObserver() {
  return { disconnect: nothing, observe: nothing, unobserve: nothing };
});

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", NoResize);
});
afterEach(() => {
  cleanup();
  restoreAction.mockReset();
  vi.unstubAllGlobals();
});

const lastForm = () => restoreAction.mock.calls.at(-1)?.[1] as FormData;

async function toChoice() {
  restoreAction.mockResolvedValueOnce({
    email: EMAIL,
    error: null,
    restorableUntil: "2027-01-31T02:30:00Z",
    step: "choose",
  });
  render(<RestoreForm />);
  fireEvent.change(screen.getByLabelText("Email address of the account"), {
    target: { value: EMAIL },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send me a code" }));
  await screen.findByRole("heading", { name: "Bring your account back?" });
}

describe("RestoreForm", () => {
  it("stays on the page and says what is unknown when the answer is lost", async () => {
    await toChoice();
    restoreAction.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    fireEvent.click(screen.getByRole("button", { name: "Restore my account" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "your account may be open again already"
    );
    expect(
      screen.getByRole("heading", { name: "Bring your account back?" })
    ).toBeTruthy();
  });

  it("offers a new email code at the authenticator step too", async () => {
    restoreAction.mockResolvedValueOnce({
      code: "123456",
      email: EMAIL,
      error: null,
      step: "second",
    });
    render(<RestoreForm />);
    fireEvent.change(screen.getByLabelText("Email address of the account"), {
      target: { value: EMAIL },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send me a code" }));
    restoreAction.mockResolvedValueOnce({
      email: EMAIL,
      error: null,
      step: "code",
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "Email me a new code" })
    );
    expect(
      await screen.findByRole("heading", { name: "Check your email" })
    ).toBeInTheDocument();
    expect(lastForm().get("intent")).toBe("send");
  });

  it("asks for the email address, then the code", async () => {
    restoreAction.mockResolvedValueOnce({
      email: EMAIL,
      error: null,
      resendAfterSeconds: 60,
      step: "code",
    });
    render(<RestoreForm />);
    fireEvent.change(screen.getByLabelText("Email address of the account"), {
      target: { value: EMAIL },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send me a code" }));
    expect(
      await screen.findByRole("heading", { name: "Check your email" })
    ).toBeInTheDocument();
    expect(lastForm().get("intent")).toBe("send");
    expect(lastForm().get("email")).toBe(EMAIL);
    expect(screen.getByLabelText("6-digit code")).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: "Use another email address" })
    );
    expect(
      screen.getByRole("heading", { name: "Restore your account" })
    ).toBeInTheDocument();
  });

  it("names the final date and restores", async () => {
    await toChoice();
    expect(screen.getByText(FINAL_DATE)).toBeInTheDocument();
    restoreAction.mockResolvedValueOnce({
      email: EMAIL,
      error: null,
      step: "restored",
    });
    fireEvent.click(screen.getByLabelText(NOT_ME));
    fireEvent.click(screen.getByRole("button", { name: "Restore my account" }));
    expect(
      await screen.findByRole("heading", { name: "Your account is open again" })
    ).toBeInTheDocument();
    expect(lastForm().get("intent")).toBe("restore");
    expect(lastForm().get("closed_by_someone_else")).toBe("on");
    expect(screen.getByRole("link", { name: "Sign in" })).toBeInTheDocument();
  });

  it("deletes now only once the word is typed", async () => {
    await toChoice();
    const button = screen.getByRole("button", {
      hidden: true,
      name: "Delete my account now",
    });
    expect(button).toBeDisabled();
    fireEvent.click(screen.getByText("Delete it now instead"));
    fireEvent.change(screen.getByLabelText(CONFIRM), {
      target: { value: "DELETE" },
    });
    expect(button).toBeEnabled();
    restoreAction.mockResolvedValueOnce({
      email: EMAIL,
      error: null,
      step: "wiped",
    });
    fireEvent.click(button);
    await waitFor(() => expect(lastForm().get("intent")).toBe("wipe"));
    expect(
      await screen.findByRole("heading", { name: "Your account is deleted" })
    ).toBeInTheDocument();
  });
});

it.each([
  [400, "new code"],
  [404, "This download is no longer available."],
  [409, "no longer"],
  [429, "20 requests an hour"],
  [500, "could not"],
] as const)(
  "explains download refusal %i on the choice step",
  async (status, words) => {
    await toChoice();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(null, { status, headers: { "retry-after": "3600" } })
        )
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Readable page (HTML)" })
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(words);
    expect(
      screen.getByRole("button", { name: "Restore my account" })
    ).toBeEnabled();
  }
);
it("does not blame the daily limit for too many requests", async () => {
  await toChoice();
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValue(
        new Response(null, { status: 429, headers: { "retry-after": "60" } })
      )
  );
  fireEvent.click(screen.getByRole("button", { name: "Readable page (HTML)" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Too many requests. Try again in a minute."
  );
});
it("downloads JSON without navigating or spending the choice", async () => {
  await toChoice();
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(nothing);
  vi.stubGlobal("URL", {
    createObjectURL: () => "blob:file",
    revokeObjectURL: nothing,
  });
  const download = vi.fn().mockResolvedValue(
    new Response("{}", {
      headers: {
        "content-type": "application/json",
        "content-disposition": "attachment",
      },
    })
  );
  vi.stubGlobal("fetch", download);
  fireEvent.click(
    screen.getByRole("button", { name: "File for another service (JSON)" })
  );
  await waitFor(() => expect(click).toHaveBeenCalledOnce());
  expect(JSON.parse(download.mock.calls.at(0)?.[1].body)).toEqual({
    email: EMAIL,
    format: "json",
    restorableUntil: "2027-01-31T02:30:00Z",
  });
  expect(
    screen.getByRole("button", { name: "Restore my account" })
  ).toBeEnabled();
  expect(screen.getByText("Delete it now instead")).toBeVisible();
  click.mockRestore();
});
