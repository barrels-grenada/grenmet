import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ShiftsByDay } from "@/lib/my-shifts";
import { RosteredShiftFields } from "./rostered-shift-fields";

function show(shifts: ShiftsByDay | null, initialDay?: string) {
  render(
    <RosteredShiftFields
      dayLabel="Day"
      dayName="day"
      id="f"
      initialDay={initialDay}
      maxLength={10}
      shiftLabel="Shift"
      shiftName="shift"
      shifts={shifts}
    />
  );
}
function change(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
const SHIFTS = { "2026-12-24": "M", "2026-12-25": "N" };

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
        "The published roster has no single shift for you on this day."
      )
    ).toBeInTheDocument();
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
