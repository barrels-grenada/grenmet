import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { StationSettingsCard } from "./eregister-station-settings";

vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const SETTINGS = {
  qfeOffsetHpa: 0.5,
  qnhOffsetHpa: 0.2,
  seaLevelOffsetHpa: 1.4,
  totalCorrectionHpa: -0.3,
};

describe("StationSettingsCard", () => {
  it("frees the button and keeps the amounts when the save gets no answer", async () => {
    const onSave = vi.fn().mockRejectedValue(new TypeError("Failed"));
    render(<StationSettingsCard onSave={onSave} settings={SETTINGS} />);
    const amount = screen.getByLabelText("QFE amount (hPa)");
    fireEvent.change(amount, { target: { value: "0.7" } });
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "not certain that the settings were saved"
    );
    expect(screen.getByRole("button", { name: "Save settings" })).toBeEnabled();
    expect(amount).toHaveValue("0.7");
    expect(onSave).toHaveBeenCalledWith({ ...SETTINGS, qfeOffsetHpa: 0.7 });
  });
});
