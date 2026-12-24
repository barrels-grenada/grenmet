// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BackToStart } from "@/components/back-to-start";

afterEach(cleanup);

describe("BackToStart", () => {
  it("sends the tab to the app once", () => {
    const go = vi.fn();
    const { rerender } = render(<BackToStart go={go} />);
    rerender(<BackToStart go={go} />);
    expect(go).toHaveBeenCalledTimes(1);
  });

  it("says what happened and links to the app for a browser that stays", () => {
    render(<BackToStart go={vi.fn()} />);
    expect(screen.getByRole("status")).toHaveTextContent(
      "There is no page at this address."
    );
    const link = screen.getByRole("link", { name: "Open Barrels Parking" });
    expect(link).toHaveAttribute("href", "/");
  });
});
