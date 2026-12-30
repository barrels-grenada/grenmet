import { SignInNotFinished } from "@barrelsgd/ui/components/sign-in-not-finished";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

describe("SignInNotFinished", () => {
  it("says what happened, where, and offers one way on", () => {
    render(
      <SignInNotFinished
        app="HR"
        help="Ask your HR administrator if it keeps happening."
        retryHref="/auth/start?returnTo=%2F"
      />
    );
    expect(screen.getByText("HR")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 1, name: "Sign-in did not finish" })
    ).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Nothing was changed");
    expect(screen.getByRole("link", { name: "Try again" })).toHaveAttribute(
      "href",
      "/auth/start?returnTo=%2F"
    );
    expect(screen.getAllByRole("link")).toHaveLength(1);
  });
});
