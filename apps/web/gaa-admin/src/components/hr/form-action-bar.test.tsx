import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { FormActionBar } from "./form-action-bar";

it.each([
  ["Save", { isSaving: true }],
  ["Submit", { isSubmitting: true }],
])("returns focus to %s when the change finishes", (name, locked) => {
  const actions = {
    onDownloadPdf: vi.fn(),
    onReset: vi.fn(),
    onSave: vi.fn(),
    onSubmit: vi.fn(),
  };
  const { rerender } = render(<FormActionBar {...actions} />);
  const button = screen.getByRole("button", { name });
  button.focus();
  fireEvent.click(button);
  rerender(<FormActionBar {...actions} {...locked} />);
  expect(button).toBeDisabled();
  // In the browser, disabling the focused button can move focus to the page.
  button.blur();
  rerender(<FormActionBar {...actions} />);
  expect(button).toHaveFocus();
});

it("leaves focus on the next control if the user moves it during a save", () => {
  const actions = {
    onDownloadPdf: vi.fn(),
    onReset: vi.fn(),
    onSave: vi.fn(),
  };
  const content = (isSaving: boolean) => (
    <>
      <FormActionBar {...actions} isSaving={isSaving} />
      <button type="button">Next section</button>
    </>
  );
  const { rerender } = render(content(false));
  const save = screen.getByRole("button", { name: "Save" });
  save.focus();
  fireEvent.click(save);
  rerender(content(true));
  const next = screen.getByRole("button", { name: "Next section" });
  next.focus();
  rerender(content(false));
  expect(next).toHaveFocus();
});
