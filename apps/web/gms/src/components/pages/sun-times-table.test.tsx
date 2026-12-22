import { render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { SunTimesTable } from "./sun-times-table";

it("starts on the Grenada date and shows seven days across New Year", () => {
  // It is still 31 December in Grenada.
  render(<SunTimesTable now={new Date("2027-01-01T03:00:00Z")} />);
  const table = screen.getByRole("table");
  const rows = within(table).getAllByRole("row").slice(1);
  expect(rows).toHaveLength(7);
  const cells = rows.map((row) =>
    within(row)
      .getAllByRole("cell")
      .map((cell) => cell.textContent)
  );
  expect(cells[0]).toEqual([
    "Thu 31 Dec",
    "6:26 a.m.",
    "5:52 p.m.",
    "11 h 26 min",
  ]);
  expect(cells.at(-1)).toEqual([
    "Wed 6 Jan",
    "6:29 a.m.",
    "5:55 p.m.",
    "11 h 27 min",
  ]);
  expect(screen.getByText("Point Salines", { exact: false })).toBeVisible();
});
