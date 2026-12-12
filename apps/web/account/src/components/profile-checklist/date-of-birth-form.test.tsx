import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { saveDateOfBirthAction } = vi.hoisted(() => ({
  saveDateOfBirthAction: vi.fn(),
}));
vi.mock("@/app/profile/actions", () => ({ saveDateOfBirthAction }));

import { DateOfBirthForm } from "./date-of-birth-form";

const LATER_ONLY = /cannot move it earlier/u;
const NO_RE_ADD = /cannot add one again yourself/u;

beforeEach(() => saveDateOfBirthAction.mockReset());
afterEach(cleanup);

describe("DateOfBirthForm", () => {
  it("labels the date field and says the later-only rule in advance", () => {
    render(<DateOfBirthForm dateOfBirth="" locked={false} />);

    const field = screen.getByLabelText("Date of birth");
    expect(field).toHaveAttribute("type", "date");
    expect(field.getAttribute("aria-describedby")).toBeTruthy();
    expect(screen.getByText(LATER_ONLY)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Remove date of birth" })
    ).toBeNull();
  });

  it("offers removal only when a date is stored", () => {
    render(<DateOfBirthForm dateOfBirth="1990-05-17" locked={false} />);

    expect(screen.getByLabelText("Date of birth")).toHaveValue("1990-05-17");
    expect(
      screen.getByRole("button", { name: "Remove date of birth" })
    ).toHaveAttribute("value", "remove");
  });

  it("shows a refusal beside the field and keeps what was typed", async () => {
    saveDateOfBirthAction.mockResolvedValue({
      fieldErrors: { date_of_birth: "Enter a date of birth." },
      formError: null,
      values: { date_of_birth: "" },
    });
    render(<DateOfBirthForm dateOfBirth="" locked={false} />);

    const form = screen
      .getByRole("button", { name: "Save date of birth" })
      .closest("form");
    if (!form) throw new Error("form missing");
    fireEvent.submit(form);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Enter a date of birth.");
    expect(screen.getByLabelText("Date of birth")).toHaveAttribute(
      "aria-invalid",
      "true"
    );
  });

  it("explains instead of offering the form after a removal", () => {
    render(<DateOfBirthForm dateOfBirth="" locked />);

    expect(screen.queryByLabelText("Date of birth")).toBeNull();
    expect(screen.getByText(NO_RE_ADD)).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Back to personal info" })
    ).toHaveAttribute("href", "/profile");
  });
});
