import { act, fireEvent, render, screen } from "@testing-library/react";
import { toast } from "sonner";
import { expect, it, vi } from "vitest";
import { reportError } from "@/lib/report-error";
import { OneChangeAtATime, useOneChange } from "./one-change";

vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

function Section({ change }: { change: () => Promise<unknown> }) {
  const { locked, start } = useOneChange();
  return (
    <button disabled={locked} onClick={() => start(change)} type="button">
      Change
    </button>
  );
}

it.each([
  [
    "throws at once",
    () => {
      throw new RangeError("Invalid time value");
    },
  ],
  ["is refused", () => Promise.reject(new Error("offline"))],
])(
  "gives the lock back when a change %s, reports it and says so",
  async (_, change) => {
    vi.mocked(reportError).mockClear();
    const said = vi.spyOn(toast, "error");
    said.mockClear();
    render(
      <OneChangeAtATime>
        <Section change={change} />
      </OneChangeAtATime>
    );
    const button = screen.getByRole("button", { name: "Change" });
    fireEvent.click(button);
    await act(() => Promise.resolve());
    expect(button).toBeEnabled();
    expect(reportError).toHaveBeenCalledOnce();
    expect(said).toHaveBeenCalledExactlyOnceWith(
      "Something went wrong. Check whether this change was made before you try it again."
    );
  }
);

it("shares the lock of the dialog around it", () => {
  render(
    <OneChangeAtATime>
      <Section change={() => new Promise(() => undefined)} />
      <OneChangeAtATime>
        <Section change={() => Promise.resolve()} />
      </OneChangeAtATime>
    </OneChangeAtATime>
  );
  const [outer, inner] = screen.getAllByRole("button", { name: "Change" });
  fireEvent.click(outer as HTMLElement);
  expect(inner).toBeDisabled();
});
