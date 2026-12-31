import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { Pager } from "./pager";

it.each([
  [0, null],
  [1, "1 employee"],
  [20, "20 employees"],
])("has no buttons for %i on one page", (count, words) => {
  const { container } = render(
    <Pager count={count} onPage={vi.fn()} page={1} what="employee" />
  );
  expect(screen.queryByRole("button")).toBeNull();
  expect(container.textContent).toBe(words ?? "");
});

it("goes back and forth, and not over the ends", () => {
  const onPage = vi.fn();
  const { rerender } = render(
    <Pager count={41} onPage={onPage} page={1} what="employee" />
  );
  expect(screen.getByText("Page 1 of 3 · 41 employees")).toBeVisible();
  const back = screen.getByRole("button", { name: "Previous employees" });
  const next = screen.getByRole("button", { name: "Next employees" });
  expect(back).toBeDisabled();
  fireEvent.click(next);
  expect(onPage).toHaveBeenLastCalledWith(2);
  rerender(<Pager count={41} onPage={onPage} page={3} what="employee" />);
  expect(next).toBeDisabled();
  fireEvent.click(back);
  expect(onPage).toHaveBeenLastCalledWith(2);
});

it("still leads back when the last page has become empty", () => {
  render(<Pager count={20} onPage={vi.fn()} page={2} what="record" />);
  expect(
    screen.getByRole("button", { name: "Previous records" })
  ).toBeEnabled();
  expect(screen.getByRole("button", { name: "Next records" })).toBeDisabled();
});
