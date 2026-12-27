// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useEffect, useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Sheet } from "./sheet";

afterEach(cleanup);

/** jsdom never finishes the closing slide, so "closed" means data-state. */
function openSheet(): HTMLElement | null {
  const sheet = screen.queryByRole("dialog", { hidden: true });
  return sheet?.getAttribute("data-state") === "open" ? sheet : null;
}

/** Ends the closing slide, as a browser does, so the sheet leaves the page. */
function finishSlide() {
  const sheet = screen.getByRole("dialog", { hidden: true });
  const ended = new Event("animationend", { bubbles: true });
  Object.assign(ended, {
    animationName: getComputedStyle(sheet).animationName,
  });
  fireEvent(sheet, ended);
}

function Harness({
  chosenField = true,
  onClose = vi.fn(),
}: {
  readonly chosenField?: boolean;
  readonly onClose?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  return (
    <>
      <button onClick={() => setOpen(true)} type="button">
        Open
      </button>
      <Sheet
        {...(chosenField ? { initialFocus: field } : {})}
        onClose={() => {
          onClose();
          setOpen(false);
        }}
        open={open}
        title="Type a number"
      >
        <input aria-label="Number" ref={field} />
        <button onClick={() => setOpen(false)} type="button">
          Done
        </button>
      </Sheet>
    </>
  );
}

/** A button that takes the focus when it appears, as a result screen does. */
function Result() {
  const next = useRef<HTMLButtonElement>(null);
  useEffect(() => next.current?.focus(), []);
  return (
    <button ref={next} type="button">
      Next
    </button>
  );
}

/** Opens a sheet that a result replaces, and beside it when `keepSheet`. */
function Replaced({ keepSheet }: { readonly keepSheet: boolean }) {
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)} type="button">
        Open
      </button>
      {done ? <Result /> : null}
      {done && !keepSheet ? null : (
        <Sheet onClose={() => setOpen(false)} open={open} title="Type a number">
          <button
            onClick={() => {
              setOpen(false);
              setDone(true);
            }}
            type="button"
          >
            Check
          </button>
        </Sheet>
      )}
    </>
  );
}

/** Radix moves the focus in a timer after the sheet leaves the page. */
function afterTimers(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 20);
  });
}

describe("Sheet", () => {
  it("renders nothing while closed", () => {
    render(<Harness />);
    expect(openSheet()).toBeNull();
  });

  it("opens labelled by its title, with focus in the chosen field", () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    const sheet = openSheet();
    expect(sheet).not.toBeNull();
    expect(sheet).toHaveAccessibleName("Type a number");
    expect(document.activeElement).toBe(screen.getByLabelText("Number"));
  });

  it("takes the focus itself when no field is chosen", () => {
    render(<Harness chosenField={false} />);
    const button = screen.getByRole("button", { name: "Open" });
    button.focus();
    fireEvent.click(button);
    expect(openSheet()).not.toBeNull();
    expect(document.activeElement).toBe(openSheet());
  });

  it.each([true, false])(
    "gives the focus back to the button after Escape (chosen field: %s)",
    async (chosenField) => {
      render(<Harness chosenField={chosenField} />);
      const button = screen.getByRole("button", { name: "Open" });
      button.focus();
      fireEvent.click(button);
      fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
      finishSlide();
      await waitFor(() => expect(document.activeElement).toBe(button));
      expect(screen.queryByRole("dialog", { hidden: true })).toBeNull();
    }
  );

  it.each([true, false])(
    "leaves the focus with what took it meanwhile (sheet slides away: %s)",
    async (keepSheet) => {
      render(<Replaced keepSheet={keepSheet} />);
      const button = screen.getByRole("button", { name: "Open" });
      button.focus();
      fireEvent.click(button);
      fireEvent.click(screen.getByRole("button", { name: "Check" }));
      if (keepSheet) {
        finishSlide();
      }
      await act(afterTimers);
      expect(screen.queryByRole("dialog", { hidden: true })).toBeNull();
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Next" })
      );
    }
  );

  it("closes on Escape and tells the parent", () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    fireEvent.keyDown(screen.getByLabelText("Number"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(openSheet()).toBeNull();
  });

  it("starts each opening with fresh contents", () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    fireEvent.change(screen.getByLabelText("Number"), {
      target: { value: "042" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    fireEvent.click(screen.getByRole("button", { name: "Open", hidden: true }));
    expect(screen.getByLabelText("Number")).toHaveValue("");
  });
});
