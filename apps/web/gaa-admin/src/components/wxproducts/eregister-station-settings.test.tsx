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

  it.each([
    [0.3, "0.3"],
    [0.35, "0.35"],
    [-0.05, "-0.05"],
    [1, "1.0"],
    [0.1 + 0.2, "0.3"],
  ])("shows the stored amount %s as %s", (stored, shown) => {
    render(
      <StationSettingsCard
        onSave={vi.fn()}
        settings={{ ...SETTINGS, qfeOffsetHpa: stored }}
      />
    );
    expect(screen.getByLabelText("QFE amount (hPa)")).toHaveValue(shown);
  });
});
