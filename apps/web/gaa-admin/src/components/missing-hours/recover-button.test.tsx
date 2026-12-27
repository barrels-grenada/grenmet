import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  can: vi.fn(),
  recover: vi.fn(),
  refresh: vi.fn(),
}));
// Stands for the client that names the account of the page (tested in account-changed.test.tsx).
vi.mock("@/lib/page-account-client", () => ({
  useAccountClient: () => "page-client",
}));
vi.mock("@barrelsgd/api-client", () => ({
  eregisterRecoverMissingHour: mocks.recover,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mocks.refresh }),
}));
vi.mock("@/components/wxproducts/eregister-access", () => ({
  useEregisterCan: () => mocks.can,
}));

import { failureText, RecoverButton } from "./recover-button";

const HOUR = "2026-12-10T03:00:00Z";
const BUTTON = { name: "Check and recover" };

beforeEach(() => {
  mocks.can.mockReset().mockReturnValue(true);
  mocks.recover.mockReset();
  mocks.refresh.mockReset();
});

it("is hidden without the recover key", () => {
  mocks.can.mockReturnValue(false);
  const { container } = render(<RecoverButton hour={HOUR} />);
  expect(container).toBeEmptyDOMElement();
  expect(mocks.can).toHaveBeenCalledWith("eregister.missing_hours.recover");
});

it("sends the hour, says it was queued and refreshes the day", async () => {
  mocks.recover.mockResolvedValue({
    data: { outcome: "queued" },
    response: { status: 200 },
  });
  render(<RecoverButton hour={HOUR} />);
  fireEvent.click(screen.getByRole("button", BUTTON));
  await waitFor(() => expect(mocks.refresh).toHaveBeenCalled());
  expect(mocks.recover).toHaveBeenCalledWith(
    expect.objectContaining({ body: { hour: HOUR, station_id: "78958" } })
  );
  expect(screen.getByRole("status")).toHaveTextContent("queued it for WIS2");
});

it("says nothing was found without refreshing", async () => {
  mocks.recover.mockResolvedValue({
    data: { outcome: "nothing_found" },
    response: { status: 200 },
  });
  render(<RecoverButton hour={HOUR} />);
  fireEvent.click(screen.getByRole("button", BUTTON));
  expect(await screen.findByRole("status")).toHaveTextContent("Nothing found");
  expect(mocks.refresh).not.toHaveBeenCalled();
});

it("says the station is busy when another check is running", async () => {
  mocks.recover.mockResolvedValue({ response: { status: 409 } });
  render(<RecoverButton hour={HOUR} />);
  fireEvent.click(screen.getByRole("button", BUTTON));
  expect(await screen.findByRole("alert")).toHaveTextContent("is running");
  expect(mocks.refresh).not.toHaveBeenCalled();
});

it("reports a network failure", async () => {
  mocks.recover.mockRejectedValue(new Error("offline"));
  render(<RecoverButton hour={HOUR} />);
  fireEvent.click(screen.getByRole("button", BUTTON));
  expect(await screen.findByRole("alert")).toHaveTextContent("check failed");
});

it("words each refusal", () => {
  expect(failureText(403)).toContain("cannot recover");
  expect(failureText(422)).toContain("cannot be checked");
  expect(failureText(500)).toContain("check failed");
});
