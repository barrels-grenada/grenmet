import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { SendingSwitchCard, toSendingState } from "./eregister-sending-switch";

const OFF_NOTE = /record only/u;

it("shows the switch state and asks before turning sending off", () => {
  const onSet = vi.fn();
  render(<SendingSwitchCard onSet={onSet} sending="on" station="78958" />);

  expect(screen.getByTestId("sending-state").textContent).toContain("on");
  fireEvent.click(screen.getByRole("button", { name: "Turn sending off" }));

  // Nothing is sent to the server until the dialog is confirmed.
  expect(onSet).not.toHaveBeenCalled();
  expect(screen.getByRole("alertdialog").textContent).toMatch(OFF_NOTE);
  expect(screen.getByRole("alertdialog").textContent).toContain(
    "no WIS2 file and no email"
  );
});

it("cancelling the dialog changes nothing", () => {
  const onSet = vi.fn();
  render(<SendingSwitchCard onSet={onSet} sending="on" station="78958" />);

  fireEvent.click(screen.getByRole("button", { name: "Turn sending off" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

  expect(onSet).not.toHaveBeenCalled();
});

it("turns sending off after confirming", async () => {
  const onSet = vi.fn().mockResolvedValue("saved");
  render(<SendingSwitchCard onSet={onSet} sending="on" station="78958" />);

  fireEvent.click(screen.getByRole("button", { name: "Turn sending off" }));
  fireEvent.click(screen.getByRole("button", { name: "Turn off sending" }));

  await waitFor(() => expect(onSet).toHaveBeenCalledWith(false));
});

it("turns sending back on, also after confirming", async () => {
  const onSet = vi.fn().mockResolvedValue("saved");
  render(<SendingSwitchCard onSet={onSet} sending="off" station="78958" />);

  expect(screen.getByTestId("sending-state").textContent).toContain("off");
  fireEvent.click(screen.getByRole("button", { name: "Turn sending on" }));
  fireEvent.click(screen.getByRole("button", { name: "Turn on sending" }));

  await waitFor(() => expect(onSet).toHaveBeenCalledWith(true));
});

it("says so when the change is refused or fails", async () => {
  const onSet = vi.fn().mockResolvedValue("forbidden");
  render(<SendingSwitchCard onSet={onSet} sending="on" station="78958" />);

  fireEvent.click(screen.getByRole("button", { name: "Turn sending off" }));
  fireEvent.click(screen.getByRole("button", { name: "Turn off sending" }));

  const alert = await screen.findByTestId("sending-result");
  expect(alert.textContent).toContain("not allowed");
});

it.each([
  ["on", "Turn sending off", "Turn off sending", "Turn it off again"],
  ["off", "Turn sending on", "Turn on sending", "Reload the page to check"],
] as const)(
  "says what to do when a change from %s could not be confirmed",
  async (sending, open, confirm, advice) => {
    const onSet = vi.fn().mockResolvedValue("error");
    render(
      <SendingSwitchCard onSet={onSet} sending={sending} station="78958" />
    );

    fireEvent.click(screen.getByRole("button", { name: open }));
    fireEvent.click(screen.getByRole("button", { name: confirm }));

    const alert = await screen.findByTestId("sending-result");
    expect(alert.textContent).toContain(advice);
  }
);

it("does what the open dialog says, also when the switch is read meanwhile", async () => {
  const onSet = vi.fn().mockResolvedValue("saved");
  const { rerender } = render(
    <SendingSwitchCard onSet={onSet} sending="unknown" station="78958" />
  );

  fireEvent.click(screen.getByRole("button", { name: "Turn sending off" }));
  rerender(<SendingSwitchCard onSet={onSet} sending="off" station="78958" />);
  fireEvent.click(screen.getByRole("button", { name: "Turn off sending" }));

  await waitFor(() => expect(onSet).toHaveBeenCalledWith(false));
});

it("never says on or off for a switch it could not read, and offers only off", () => {
  render(
    <SendingSwitchCard onSet={vi.fn()} sending="unknown" station="78958" />
  );

  const state = screen.getByTestId("sending-state");
  expect(state.textContent).toContain("is not known");
  expect(state.querySelector("strong")).toBeNull();
  expect(screen.getByRole("button", { name: "Turn sending off" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Turn sending on" })).toBeNull();
});

it("cannot be changed before the switch is read", () => {
  render(
    <SendingSwitchCard onSet={vi.fn()} sending="loading" station="78958" />
  );

  expect(screen.getByTestId("sending-state").textContent).toContain("reading");
  const button = screen.getByRole("button") as HTMLButtonElement;
  expect(button.disabled).toBe(true);
});

it("reads a missing value as not known", () => {
  expect(toSendingState(undefined)).toBe("unknown");
  expect(toSendingState(true)).toBe("on");
  expect(toSendingState(false)).toBe("off");
});
