import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ParkingSubmit } from "./parking-submit";

it("sends a form once, however often the button is pressed", async () => {
  let done: () => void = () => undefined;
  const action = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        done = resolve;
      })
  );
  render(
    <form action={action}>
      <ParkingSubmit>Add to Parking</ParkingSubmit>
    </form>
  );
  await act(async () => {
    await fireEvent.click(screen.getByRole("button"));
  });
  const saving = screen.getByRole("button", { name: "Saving…" });
  expect(saving).toBeDisabled();
  fireEvent.click(saving);
  expect(action).toHaveBeenCalledOnce();
  await act(async () => {
    await done();
  });
  expect(screen.getByRole("button", { name: "Add to Parking" })).toBeEnabled();
});
