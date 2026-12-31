import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { DoneMessage } from "@/components/done-message";

it("takes the keyboard's place only when the pressed button is gone", () => {
  const { rerender } = render(<button type="button">Approve</button>);
  screen.getByRole("button").focus();
  rerender(<DoneMessage>Approved.</DoneMessage>);
  expect(screen.getByRole("status")).toHaveFocus();
});

it("leaves the focus on a button that is still there", () => {
  const { rerender } = render(<button type="button">Save</button>);
  screen.getByRole("button").focus();
  rerender(
    <>
      <button type="button">Save</button>
      <DoneMessage>Saved.</DoneMessage>
    </>
  );
  expect(screen.getByRole("status")).not.toHaveFocus();
});
