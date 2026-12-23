import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { PagesNotice } from "./pages-notice";

it("keeps focus, ignores another click and announces the same gap again", () => {
  const retry = vi.fn();
  const notice = (busy: boolean) => (
    <PagesNotice busy={busy} gaps={[["staff", "failed"]]} onRetry={retry} />
  );
  const { rerender } = render(notice(false));
  const alert = screen.getByRole("alert");
  const button = screen.getByRole("button", { name: "Try again" });
  expect(alert).toHaveTextContent("Not all staff could be loaded.");
  button.focus();
  fireEvent.click(button);
  rerender(notice(true));
  expect(button).toHaveFocus();
  expect(button).toBeEnabled();
  expect(button).toHaveAttribute("aria-disabled", "true");
  expect(alert).toBeEmptyDOMElement();
  expect(screen.getByText("Loading the list again.")).toBeVisible();
  fireEvent.click(button);
  expect(retry).toHaveBeenCalledOnce();

  rerender(notice(false));
  expect(button).toHaveFocus();
  expect(screen.getByRole("alert")).toBe(alert);
  expect(alert).toHaveTextContent("Not all staff could be loaded.");
});
