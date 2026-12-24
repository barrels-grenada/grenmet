// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StillSignedIn, WaitingWorkQuestion } from "./shared-phone";

afterEach(cleanup);

const RE_ONE = /1 waiting to send for Ann/u;
const RE_TWO = /2 waiting to send for Ann/u;

describe("WaitingWorkQuestion", () => {
  it("asks again when more work came in after it said how much", () => {
    const keys = ["a"];
    const onGoOn = vi.fn();
    render(
      <WaitingWorkQuestion
        before="Ann"
        onGoOn={onGoOn}
        onStay={vi.fn()}
        person="Ben"
        waiting={() => [...keys]}
      />
    );
    expect(screen.getByText(RE_ONE)).toBeInTheDocument();
    keys.push("b");
    const button = screen.getByRole("button", { name: "Go on as Ben" });
    fireEvent.click(button);
    expect(onGoOn).not.toHaveBeenCalled();
    expect(screen.getByText(RE_TWO)).toBeInTheDocument();
    fireEvent.click(button);
    fireEvent.click(button);
    expect(onGoOn).toHaveBeenCalledTimes(1);
  });
});

describe("StillSignedIn", () => {
  it("says what signing out deletes, and asks again when there is more", () => {
    const keys = ["a"];
    const onSignOut = vi.fn();
    render(
      <StillSignedIn
        name="Ann"
        onSignOut={onSignOut}
        waiting={() => [...keys]}
      />
    );
    expect(screen.getByText(RE_ONE)).toBeInTheDocument();
    keys.push("b");
    const button = screen.getByRole("button", { name: "Sign Ann out" });
    fireEvent.click(button);
    expect(onSignOut).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(onSignOut).toHaveBeenCalledTimes(1);
  });
});
