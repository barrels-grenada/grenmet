import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import ConsoleNotFound from "./(console)/not-found";
import NotFound from "./not-found";

vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn() }));

const { default: RouteError } = await import("./error");
const { default: ConsoleError } = await import("./(console)/error");

const error = Object.assign(new Error("x"), { digest: "abc" });

const RE_1 = /skip to/iu;

describe("pages outside the admin shell", () => {
  it("the 404 draws one skip link and one main landmark", () => {
    render(<NotFound />);
    expect(screen.getAllByRole("link", { name: RE_1 })).toHaveLength(1);
    expect(screen.getAllByRole("main")).toHaveLength(1);
    expect(
      screen.getByRole("heading", { name: "Page not found" })
    ).toBeInTheDocument();
  });

  it("the error page draws one skip link and one main landmark", () => {
    render(<RouteError error={error} retry={vi.fn()} />);
    expect(screen.getAllByRole("link", { name: RE_1 })).toHaveLength(1);
    expect(screen.getAllByRole("main")).toHaveLength(1);
    expect(screen.getByText("Reference: abc")).toBeInTheDocument();
  });
});

describe("pages inside the admin shell", () => {
  it("add no skip link and no landmark of their own", () => {
    render(
      <>
        <ConsoleNotFound />
        <ConsoleError error={error} retry={vi.fn()} />
      </>
    );
    expect(screen.queryByRole("link", { name: RE_1 })).toBeNull();
    expect(screen.queryByRole("main")).toBeNull();
  });
});
