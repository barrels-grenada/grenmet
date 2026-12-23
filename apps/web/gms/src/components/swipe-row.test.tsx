import { SwipeRow } from "@barrelsgd/ui/components/swipe-row";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/** jsdom has no layout, so the row's size is told. */
function sized(client: number, scroll: number) {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(client);
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(scroll);
}

function Row() {
  return (
    <SwipeRow label="Satellite views">
      <li>Clouds</li>
      <li>Dust</li>
    </SwipeRow>
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("SwipeRow", () => {
  it("shows no arrows when everything fits", () => {
    sized(400, 400);
    render(<Row />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("list", { name: "Satellite views" })).toBeVisible();
  });

  it("gives a mouse a way forward and, at the end, a way back", () => {
    sized(400, 800);
    const scrollBy = vi.fn();
    Element.prototype.scrollBy = scrollBy;
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    render(<Row />);
    const back = screen.getByRole("button", {
      name: "Satellite views: previous",
    });
    const on = screen.getByRole("button", { name: "Satellite views: next" });
    expect(back).toHaveAttribute("aria-disabled", "true");
    expect(on).toHaveAttribute("aria-disabled", "false");

    fireEvent.click(on);
    expect(scrollBy).toHaveBeenCalledOnce();

    const list = screen.getByRole("list");
    act(() => {
      list.scrollLeft = 400;
      fireEvent.scroll(list);
    });
    expect(back).toHaveAttribute("aria-disabled", "false");
    expect(on).toHaveAttribute("aria-disabled", "true");
  });
});
