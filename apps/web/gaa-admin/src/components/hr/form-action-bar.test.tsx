import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { FormActionBar } from "./form-action-bar";

it.each([
  ["Save", { isSaving: true }],
  ["Submit", { isSubmitting: true }],
])("gives the keyboard back to %s after it was locked", (name, locked) => {
  const actions = {
    onDownloadPdf: vi.fn(),
    onReset: vi.fn(),
    onSave: vi.fn(),
    onSubmit: vi.fn(),
  };
  const { rerender } = render(<FormActionBar {...actions} />);
  const button = screen.getByRole("button", { name });
  button.focus();
  rerender(<FormActionBar {...actions} {...locked} />);
  expect(button).toBeDisabled();
  // A browser does this by itself when a button is locked; jsdom does not.
  button.blur();
  rerender(<FormActionBar {...actions} />);
  expect(button).toHaveFocus();
});
