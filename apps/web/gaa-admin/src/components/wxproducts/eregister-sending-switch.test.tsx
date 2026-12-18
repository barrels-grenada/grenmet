import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { SendingSwitchCard } from "./eregister-sending-switch";

const OFF_NOTE = /record only/u;

it("shows the switch state and asks before turning sending off", () => {
  const onSet = vi.fn();
  render(<SendingSwitchCard onSet={onSet} sendsOff={false} station="78958" />);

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
  render(<SendingSwitchCard onSet={onSet} sendsOff={false} station="78958" />);

  fireEvent.click(screen.getByRole("button", { name: "Turn sending off" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

  expect(onSet).not.toHaveBeenCalled();
});

it("turns sending off after confirming", async () => {
  const onSet = vi.fn().mockResolvedValue("saved");
  render(<SendingSwitchCard onSet={onSet} sendsOff={false} station="78958" />);

  fireEvent.click(screen.getByRole("button", { name: "Turn sending off" }));
  fireEvent.click(screen.getByRole("button", { name: "Turn off sending" }));

  await waitFor(() => expect(onSet).toHaveBeenCalledWith(false));
});

it("turns sending back on, also after confirming", async () => {
  const onSet = vi.fn().mockResolvedValue("saved");
  render(<SendingSwitchCard onSet={onSet} sendsOff station="78958" />);

  expect(screen.getByTestId("sending-state").textContent).toContain("off");
  fireEvent.click(screen.getByRole("button", { name: "Turn sending on" }));
  fireEvent.click(screen.getByRole("button", { name: "Turn on sending" }));

  await waitFor(() => expect(onSet).toHaveBeenCalledWith(true));
});

it("says so when the change is refused or fails", async () => {
  const onSet = vi.fn().mockResolvedValue("forbidden");
  render(<SendingSwitchCard onSet={onSet} sendsOff={false} station="78958" />);

  fireEvent.click(screen.getByRole("button", { name: "Turn sending off" }));
  fireEvent.click(screen.getByRole("button", { name: "Turn off sending" }));

  const alert = await screen.findByTestId("sending-result");
  expect(alert.textContent).toContain("not allowed");
});
