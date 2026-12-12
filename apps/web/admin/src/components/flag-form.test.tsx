// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FlagForm } from "./flag-form";

const actions = vi.hoisted(() => ({
  deleteFlagAction: vi.fn(),
  saveFlagAction: vi.fn(),
}));

vi.mock("@/app/(console)/flags/actions", () => actions);
vi.mock("@/app/(console)/step-up-actions", () => ({
  startPasskeyStepUpAction: vi.fn(),
  verifyStepUpAction: vi.fn(),
}));

const HEADING = "Confirm it's you";

function save() {
  fireEvent.change(screen.getByLabelText("Key"), {
    target: { value: "new-checkout" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Create flag" }));
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("FlagForm step-up", () => {
  it("shows no code form before a refusal", () => {
    render(<FlagForm />);
    expect(
      screen.queryByRole("heading", { name: HEADING })
    ).not.toBeInTheDocument();
  });

  it("mounts the code form, focused, from a state with stepUp: true", async () => {
    actions.saveFlagAction.mockResolvedValue({ stepUp: true });
    render(<FlagForm />);

    save();

    expect(
      await screen.findByRole("heading", { name: HEADING })
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByLabelText("Authenticator code")).toHaveFocus()
    );
  });

  it("opens the code form again for a second refusal after Cancel", async () => {
    // A server action's answer is a new object each time.
    actions.saveFlagAction.mockImplementation(() =>
      Promise.resolve({ stepUp: true })
    );
    render(<FlagForm />);

    save();
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(
      screen.queryByRole("heading", { name: HEADING })
    ).not.toBeInTheDocument();

    save();
    expect(
      await screen.findByRole("heading", { name: HEADING })
    ).toBeInTheDocument();
  });
});
