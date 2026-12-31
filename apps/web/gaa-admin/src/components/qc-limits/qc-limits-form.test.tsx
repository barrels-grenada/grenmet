import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  can: vi.fn(),
  put: vi.fn(),
  refresh: vi.fn(),
}));
// Stands for the client that names the account of the page (tested in account-changed.test.tsx).
vi.mock("@/lib/page-account-client", () => ({
  useAccountClient: () => "page-client",
}));
vi.mock("@barrelsgd/api-client", () => ({ eregisterPutQcLimits: mocks.put }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mocks.refresh }),
}));
vi.mock("@/components/wxproducts/eregister-access", () => ({
  useEregisterCan: () => mocks.can,
}));

import { QcLimitsForm } from "./qc-limits-form";

beforeEach(() => {
  mocks.can.mockReset().mockReturnValue(true);
  mocks.put.mockReset();
  mocks.refresh.mockReset();
});

function fill(element: string, max: string) {
  fireEvent.change(screen.getByLabelText("Element"), {
    target: { value: element },
  });
  fireEvent.change(screen.getByLabelText("Highest value"), {
    target: { value: max },
  });
}

it("hides the form without the set key", () => {
  mocks.can.mockReturnValue(false);
  const { container } = render(<QcLimitsForm limits={[]} />);
  expect(container).toBeEmptyDOMElement();
  expect(mocks.can).toHaveBeenCalledWith("eregister.qc_limits.set");
});

it("saves the parsed body and refreshes the page", async () => {
  mocks.put.mockResolvedValue({ data: {}, response: { status: 200 } });
  render(<QcLimitsForm limits={[]} />);
  fill("air_temperature", "45");
  fireEvent.click(screen.getByRole("button", { name: "Save limits" }));
  await waitFor(() => expect(mocks.refresh).toHaveBeenCalled());
  expect(mocks.put).toHaveBeenCalledWith(
    expect.objectContaining({
      body: expect.objectContaining({ range_max: 45, station_id: null }),
      path: { element: "air_temperature" },
    })
  );
  expect(screen.getByRole("status")).toHaveTextContent("Limits saved");
});

it("shows a mistake without calling the API", () => {
  render(<QcLimitsForm limits={[]} />);
  fill("air_temperature", "abc");
  fireEvent.click(screen.getByRole("button", { name: "Save limits" }));
  expect(screen.getByRole("alert")).toHaveTextContent("numbers only");
  expect(mocks.put).not.toHaveBeenCalled();
});

it.each([
  [403, "cannot set"],
  [422, "refused"],
  [500, "could not be saved"],
])("explains a %s answer", async (status, text) => {
  mocks.put.mockResolvedValue({ data: undefined, response: { status } });
  render(<QcLimitsForm limits={[]} />);
  fill("air_temperature", "45");
  fireEvent.click(screen.getByRole("button", { name: "Save limits" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(text);
  expect(mocks.refresh).not.toHaveBeenCalled();
});

it("fills the form from an existing row", () => {
  render(
    <QcLimitsForm
      limits={[
        {
          element: "wind_speed",
          max_step: null,
          range_max: 80,
          range_min: null,
          spike_sigma: null,
          spike_window: null,
          station_id: "78958",
          step_window_minutes: null,
          stuck_count: null,
          updated_at: "2026-12-16T10:00:00Z",
        },
      ]}
    />
  );
  fireEvent.change(screen.getByLabelText("Edit an existing row"), {
    target: { value: "0" },
  });
  expect(screen.getByLabelText("Element")).toHaveValue("wind_speed");
  expect(screen.getByLabelText("Highest value")).toHaveValue("80");
});

it("shows why the API refused a check for the element", async () => {
  const detail = "The stuck check does not suit wind_direction.";
  mocks.put.mockResolvedValue({
    data: undefined,
    error: { detail },
    response: { status: 422 },
  });
  render(<QcLimitsForm limits={[]} />);
  fill("wind_direction", "360");
  fireEvent.click(screen.getByRole("button", { name: "Save limits" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(detail);
});
