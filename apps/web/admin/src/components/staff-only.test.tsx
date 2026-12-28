import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { StaffOnly } from "@/components/staff-only";

const EMAIL_TEXT = /resident@example\.com/u;

it("refuses non-staff, shows the signed-in account and offers the way out", () => {
  render(<StaffOnly account="a1" email="resident@example.com" />);
  expect(
    screen.getByRole("heading", { name: "Barrels staff only" })
  ).toBeTruthy();
  expect(screen.getByText(EMAIL_TEXT)).toBeTruthy();
  const address = screen.getByText("resident@example.com", {
    selector: "span",
  });
  expect(address.parentElement?.textContent).toBe(
    "You are signed in as resident@example.com, and that account does not have access."
  );
  expect(screen.getByRole("heading", { name: "Who to ask" })).toBeTruthy();
  expect(
    screen.getByText(
      "Signing out can also end your other staff apps in this browser."
    )
  ).toBeTruthy();
  expect(screen.queryByRole("link", { name: "Organisations" })).toBeNull();
  const signOut = screen.getByRole("button", {
    name: "Sign out on this browser",
  });
  expect(signOut.getAttribute("type")).toBe("submit");
  expect(signOut.closest("form")?.getAttribute("action")).toBe("/auth/logout");
  expect(
    new FormData(signOut.closest("form") as HTMLFormElement).get("account")
  ).toBe("a1");
  expect(
    screen
      .getByRole("link", { name: "Go to your account" })
      .getAttribute("href")
  ).toBeTruthy();
});

it("still explains the refusal when the email is not known", () => {
  render(<StaffOnly account="a1" />);
  expect(
    screen.getByText("The account you are signed in with does not have access.")
  ).toBeTruthy();
});
