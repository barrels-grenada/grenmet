import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { RetryingImage } from "./retrying-image";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("asks for a picture only once it comes near the screen", () => {
  let intersect: (isIntersecting: boolean) => void = () => undefined;
  const disconnect = vi.fn();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        intersect = (isIntersecting) => callback([{ isIntersecting }]);
      }
      observe = vi.fn();
      disconnect = disconnect;
    }
  );
  render(
    <RetryingImage
      alt="Chart"
      fallback={() => null}
      fill
      src="/_backend/wxwatch/images/a.png"
      unoptimized
    />
  );
  act(() => intersect(false));
  expect(screen.queryByRole("img")).not.toBeInTheDocument();
  expect(screen.getByText("Chart")).toBeInTheDocument();

  act(() => intersect(true));
  expect(screen.getByRole("img", { name: "Chart" })).toHaveAttribute(
    "src",
    expect.stringContaining("/_backend/wxwatch/images/a.png")
  );
  expect(disconnect).toHaveBeenCalled();
});
