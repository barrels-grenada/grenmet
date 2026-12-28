import { render, screen } from "@testing-library/react";
import { useRef } from "react";
import { expect, it } from "vitest";
import { useKeepFocus } from "./use-keep-focus";

function Form({ locked, gone = false }: { gone?: boolean; locked: boolean }) {
  const place = useRef<HTMLDivElement>(null);
  useKeepFocus(locked, place);
  return (
    <div data-testid="place" ref={place} tabIndex={-1}>
      <fieldset disabled={locked}>
        <input aria-label="Name" />
        {gone ? null : <button type="submit">Save</button>}
      </fieldset>
      <button type="button">Elsewhere</button>
    </div>
  );
}

/** What a browser does by itself when a control is locked; jsdom does not. */
function browserLetsGo() {
  (document.activeElement as HTMLElement).blur();
  expect(document.body).toHaveFocus();
}

it.each(["Save", "Name"])("gives the focus back to %s", (name) => {
  const { rerender } = render(<Form locked={false} />);
  const control =
    name === "Name"
      ? screen.getByLabelText(name)
      : screen.getByRole("button", { name });
  control.focus();
  rerender(<Form locked />);
  browserLetsGo();
  rerender(<Form locked={false} />);
  expect(control).toHaveFocus();
});

it("gives it to the place around when the control is gone", () => {
  const { rerender } = render(<Form locked={false} />);
  screen.getByRole("button", { name: "Save" }).focus();
  rerender(<Form locked />);
  browserLetsGo();
  rerender(<Form gone locked={false} />);
  expect(screen.getByTestId("place")).toHaveFocus();
});

it("leaves focus that went somewhere else, and takes none that was not there", () => {
  const { rerender } = render(<Form locked={false} />);
  screen.getByRole("button", { name: "Save" }).focus();
  rerender(<Form locked />);
  const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
  elsewhere.focus();
  rerender(<Form locked={false} />);
  expect(elsewhere).toHaveFocus();

  browserLetsGo();
  rerender(<Form locked />);
  rerender(<Form locked={false} />);
  expect(document.body).toHaveFocus();
});
