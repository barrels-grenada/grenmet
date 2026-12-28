import { fireEvent, screen } from "@testing-library/react";

/** Ends a sheet's closing slide, which jsdom never does by itself. */
export function finishSlide(): void {
  const sheet = screen.getByRole("dialog", { hidden: true });
  const ended = new Event("animationend", { bubbles: true });
  Object.assign(ended, {
    animationName: getComputedStyle(sheet).animationName,
  });
  fireEvent(sheet, ended);
}
