import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PAIRING_CODE_CANCELLED } from "@/lib/push-agents";

const actions = vi.hoisted(() => ({ createPairingCodeAction: vi.fn() }));

vi.mock("@/app/(console)/devices/actions", () => actions);
vi.mock("@/app/(console)/step-up-actions", () => ({
  redeemPasskeyStepUpAction: vi.fn(),
  startPasskeyStepUpAction: vi.fn(),
  verifyStepUpAction: vi.fn(),
}));
const rethrow = vi.hoisted(() => (error: unknown) => {
  if (error instanceof Error && error.message.startsWith("NEXT_REDIRECT")) {
    throw error;
  }
});
vi.mock("next/navigation", () => ({ unstable_rethrow: rethrow }));

const { PairingCodeForm } = await import("./pairing-code-form");

const CODE = "bpc_test-pairing-code-01";
const MADE = {
  status: "created",
  code: CODE,
  id: "pair_0123456789abcdef",
  lifetimeMs: 3_600_000,
  expiresText: "15:00",
  label: "Terminal 1",
};
const NO_ANSWER = /No answer/u;
const writeText = vi.fn();

async function submit() {
  fireEvent.change(screen.getByLabelText("What the device is"), {
    target: { value: "Terminal 1" },
  });
  const form = screen
    .getByRole("button", { name: "Make pairing code" })
    .closest("form") as HTMLFormElement;
  await act(() => {
    fireEvent.submit(form);
    return Promise.resolve();
  });
}

const shown = () => document.body.innerHTML.includes(CODE);

beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  actions.createPairingCodeAction.mockResolvedValue(MADE);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("PairingCodeForm", () => {
  it("shows the code once, copies it and removes it when closed", async () => {
    render(<PairingCodeForm organisationId="org_1" />);
    await submit();
    expect(screen.getByText(CODE)).toBeInTheDocument();
    expect(screen.getByRole("region")).toHaveFocus();
    expect(screen.getByRole("region")).toHaveTextContent("until 15:00");
    expect(window.location.href).not.toContain(CODE);

    await act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
      return Promise.resolve();
    });
    expect(writeText).toHaveBeenCalledWith(CODE);
    expect(screen.getByRole("status")).toHaveTextContent("on your clipboard");

    fireEvent.click(
      screen.getByRole("button", { name: "Done, hide the code" })
    );
    expect(shown()).toBe(false);
    expect(screen.getByLabelText("What the device is")).toHaveFocus();
  });

  it("hides the displayed code when that pairing code is cancelled", async () => {
    render(<PairingCodeForm organisationId="org_1" />);
    await submit();
    act(() => {
      window.dispatchEvent(
        new CustomEvent(PAIRING_CODE_CANCELLED, { detail: "pair_other" })
      );
    });
    expect(screen.getByText(CODE)).toBeInTheDocument();
    act(() => {
      window.dispatchEvent(
        new CustomEvent(PAIRING_CODE_CANCELLED, { detail: MADE.id })
      );
    });
    expect(screen.queryByText(CODE)).toBeNull();
  });

  it("asks for the station of a weather station and names it with the code", async () => {
    actions.createPairingCodeAction.mockResolvedValue({
      ...MADE,
      station: "AWS-1",
    });
    render(<PairingCodeForm organisationId="org_1" />);
    expect(screen.queryByLabelText("Station number")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("What it sends"), {
      target: { value: "station_readings" },
    });
    const station = screen.getByLabelText("Station number");
    expect(station).toBeRequired();
    // Refused, never cut off: a shorter number would be another station.
    expect(station).not.toHaveAttribute("maxlength");
    fireEvent.change(station, { target: { value: "1".repeat(65) } });
    expect(station).toBeInvalid();
    fireEvent.change(station, { target: { value: "1".repeat(64) } });
    expect(station).toBeValid();
    fireEvent.change(station, { target: { value: "AWS-1" } });
    await submit();
    const sent = actions.createPairingCodeAction.mock.calls[0]?.[0] as FormData;
    expect(sent.get("use")).toBe("station_readings");
    expect(sent.get("station")).toBe("AWS-1");
    expect(screen.getByRole("region")).toHaveTextContent("station AWS-1 only");
  });

  it("says when the code could not be copied", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    render(<PairingCodeForm organisationId="org_1" />);
    await submit();
    await act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
      return Promise.resolve();
    });
    expect(screen.getByRole("status")).toHaveTextContent("could not be copied");
  });

  it("removes an expired code and says so", async () => {
    vi.useFakeTimers();
    render(<PairingCodeForm organisationId="org_1" />);
    await submit();
    expect(shown()).toBe(true);
    act(() => {
      vi.advanceTimersByTime(3_600_000);
    });
    expect(shown()).toBe(false);
    expect(screen.getByRole("alert")).toHaveTextContent("has expired");
  });

  it.each([
    [3_600_000, false],
    [3_000_000, true],
  ])("counts a slow answer of %i ms against the code", async (slow, shows) => {
    vi.useFakeTimers();
    actions.createPairingCodeAction.mockImplementation(() => {
      vi.advanceTimersByTime(slow);
      return Promise.resolve(MADE);
    });
    render(<PairingCodeForm organisationId="org_1" />);
    await submit();
    expect(shown()).toBe(shows);
    act(() => {
      vi.advanceTimersByTime(3_600_000 - slow);
    });
    expect(shown()).toBe(false);
    expect(screen.getByRole("alert")).toHaveTextContent("has expired");
  });

  it("sends one request for a double click", async () => {
    let finish: (value: unknown) => void = () => undefined;
    actions.createPairingCodeAction.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    render(<PairingCodeForm organisationId="org_1" />);
    const form = screen
      .getByRole("button", { name: "Make pairing code" })
      .closest("form") as HTMLFormElement;
    act(() => {
      fireEvent.submit(form);
      fireEvent.submit(form);
    });
    expect(actions.createPairingCodeAction).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Making code…" })).toBeDisabled();
    await act(() => {
      finish(MADE);
      return Promise.resolve();
    });
    expect(shown()).toBe(true);
  });

  it.each([
    [{ status: "refused", message: "No code was made." }, "No code was made."],
    [{ status: "step-up" }, "Confirm it's you"],
  ])("handles %o", async (result, words) => {
    actions.createPairingCodeAction.mockResolvedValue(result);
    render(<PairingCodeForm organisationId="org_1" />);
    await submit();
    expect(screen.getByText(words)).toBeInTheDocument();
  });

  it("lets a redirect through", async () => {
    const thrown = vi.fn();
    const others = process.listeners("unhandledRejection");
    process.removeAllListeners("unhandledRejection");
    process.on("unhandledRejection", thrown);
    try {
      actions.createPairingCodeAction.mockRejectedValue(
        new Error("NEXT_REDIRECT /signin")
      );
      render(<PairingCodeForm organisationId="org_1" />);
      await submit();
      await vi.waitFor(() => expect(thrown).toHaveBeenCalled());
      expect(screen.queryByText(NO_ANSWER)).not.toBeInTheDocument();
    } finally {
      process.removeAllListeners("unhandledRejection");
      for (const listener of others) process.on("unhandledRejection", listener);
    }
  });

  it.each(["pagehide", "pageshow"])(
    "drops an open code on %s",
    async (type) => {
      render(<PairingCodeForm organisationId="org_1" />);
      await submit();
      const event = new Event(type);
      Object.defineProperty(event, "persisted", { value: true });
      act(() => {
        window.dispatchEvent(event);
      });
      expect(shown()).toBe(false);
    }
  );

  it("moves focus to the expiry message when the code had it", async () => {
    vi.useFakeTimers();
    render(<PairingCodeForm organisationId="org_1" />);
    await submit();
    act(() => {
      vi.advanceTimersByTime(3_600_000);
    });
    expect(screen.getByRole("alert")).toHaveFocus();
  });

  it("says when the server does not answer", async () => {
    actions.createPairingCodeAction.mockRejectedValue(new Error("offline"));
    render(<PairingCodeForm organisationId="org_1" />);
    await submit();
    expect(screen.getByRole("alert")).toHaveTextContent("No answer");
  });
});
