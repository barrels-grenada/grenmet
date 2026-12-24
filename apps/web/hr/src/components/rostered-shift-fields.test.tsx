import { fireEvent, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { MyShifts } from "@/lib/my-shifts";
import { RosteredShiftFields } from "./rostered-shift-fields";

function fields(
  shifts: MyShifts | null,
  initialDay?: string,
  initialShift?: string
) {
  return (
    <RosteredShiftFields
      dayLabel="Day"
      dayName="day"
      id="f"
      initialDay={initialDay}
      initialShift={initialShift}
      maxLength={10}
      shiftLabel="Shift"
      shiftName="shift"
      shifts={shifts}
    />
  );
}
function show(...args: Parameters<typeof fields>) {
  render(fields(...args));
}
function change(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
const SHIFTS: MyShifts = {
  byDay: { "2026-12-24": "M", "2026-12-25": "N" },
  end: "2027-02-22",
  start: "2026-11-24",
};

describe("RosteredShiftFields", () => {
  it("fills the shift of the day, says where from, and follows the day", () => {
    show(SHIFTS, "2026-12-24");
    expect(screen.getByLabelText("Shift")).toHaveValue("M");
    expect(screen.getByLabelText("Shift")).toHaveAccessibleDescription(
      "From the published roster. Change it if it is wrong."
    );
    change("Day", "2026-12-25");
    expect(screen.getByLabelText("Shift")).toHaveValue("N");
  });

  it("keeps what the person typed, also when they emptied it", () => {
    show(SHIFTS, "2026-12-24");
    change("Shift", "D");
    change("Day", "2026-12-25");
    expect(screen.getByLabelText("Shift")).toHaveValue("D");
    expect(
      screen.getByText("The published roster says N.")
    ).toBeInTheDocument();
    change("Shift", "");
    expect(screen.getByLabelText("Shift")).toHaveValue("");
  });

  it("says so when the roster has no shift or could not be read", () => {
    show(SHIFTS, "2026-12-26");
    expect(screen.getByLabelText("Shift")).toHaveValue("");
    expect(
      screen.getByText(
        "The published roster gives no single working shift for you on this day."
      )
    ).toBeInTheDocument();
  });

  it("does not say what it did not read", () => {
    show(SHIFTS, "2027-03-01");
    expect(
      screen.getByText(
        "We did not look this far on the roster. Type your shift."
      )
    ).toBeInTheDocument();
  });

  it("fills nothing in the page a browser without scripts gets", () => {
    const page = document.createElement("div");
    page.innerHTML = renderToString(fields(SHIFTS, "2026-12-24"));
    expect(page.querySelector("[name=day]")).toHaveValue("2026-12-24");
    expect(page.querySelector("[name=shift]")).toHaveValue("");
    expect(page).not.toHaveTextContent("From the published roster");
  });

  it("keeps the shift a refused form sent, also an empty one", () => {
    show(SHIFTS, "2026-12-25", "");
    expect(screen.getByLabelText("Shift")).toHaveValue("");
  });

  it("asks for the shift when the roster could not be read", () => {
    show(null);
    expect(
      screen.getByText(
        "We could not read the roster just now. Type your shift."
      )
    ).toBeInTheDocument();
  });
});
