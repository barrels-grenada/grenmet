import type { TrainingMatrixPublic } from "@barrelsgd/api-client";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { TrainingMatrix } from "./training-matrix";

const MATRIX: TrainingMatrixPublic = {
  count: 1,
  courses: [
    { key: "fire safety", name: "Fire safety" },
    { key: "first aid", name: "First aid" },
    { key: "radio", name: "Radio" },
  ],
  data: [
    {
      cells: [
        {
          course_key: "fire safety",
          ends_on: "2027-03-03",
          status: "ends_soon",
        },
        { course_key: "first aid", ends_on: null, status: "missing" },
        { course_key: "radio", ends_on: null, status: "not_needed" },
      ],
      department_id: "ops",
      department_name: "Operations",
      name: "Ada Lovelace",
      position: "Duty Officer",
      user_id: "33333333-3333-4333-8333-333333333333",
    },
  ],
  departments: [],
  page: 1,
  reminder_days: [60, 30, 7],
  size: 25,
  totals: { ended: 0, ends_soon: 1, missing: 1, valid: 0 },
};

describe("TrainingMatrix", () => {
  it("names the person and the course of every cell in the table", () => {
    render(<TrainingMatrix matrix={MATRIX} />);
    const table = screen.getByRole("table");
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((cell) => cell.textContent)
    ).toEqual(["Employee", "Fire safety", "First aid", "Radio"]);
    const row = within(table).getByRole("rowheader");
    expect(row).toHaveTextContent("Ada Lovelace");
    const cells = within(table).getAllByRole("cell");
    expect(cells[0]).toHaveTextContent("Ends soonuntil 3 Mar 2027");
    expect(cells[1]).toHaveTextContent("Missing");
    expect(cells[2]).toHaveTextContent("Not needed");
  });

  it("lists only what the person needs on a phone", () => {
    render(<TrainingMatrix matrix={MATRIX} />);
    const list = screen.getByRole("list", { name: "Training of each person" });
    expect(list).toHaveTextContent("Fire safety");
    expect(list).toHaveTextContent("First aid");
    expect(list).not.toHaveTextContent("Radio");
  });
});
