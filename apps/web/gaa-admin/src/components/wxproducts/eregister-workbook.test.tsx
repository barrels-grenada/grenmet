import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ComponentProps } from "react";
import { expect, it, vi } from "vitest";
import type { StationSettings } from "./eregister-derived";
import { ERegisterWorkbook } from "./eregister-workbook";

const EXPECTED_TEXT = /NSC 28\/21 Q1013=/u;
const PAST_WEATHER = /W1W2 over the past/u;
const TRACE_GUIDANCE = /990 means trace/u;
const WARNING_TEXT = /Q1014 differs/u;

function renderWorkbook(
  issues: {
    code?: string;
    field: string;
    message: string;
    severity?: "error" | "warning";
  }[],
  extra: {
    onSaveStationSettings?: ComponentProps<
      typeof ERegisterWorkbook
    >["onSaveStationSettings"];
    onSubmit?: () => void;
    onValidationIssuesChange?: ComponentProps<
      typeof ERegisterWorkbook
    >["onValidationIssuesChange"];
    onValueChange?: (key: string, value: string) => void;
    expectedMetar?: string | null;
    stationSettings?: StationSettings | null;
    values?: Record<string, string>;
  } = {}
) {
  render(
    <ERegisterWorkbook
      expectedMetar={extra.expectedMetar}
      issues={issues.map((issue) => ({ code: "test", ...issue }))}
      metarPreview="TGPY"
      observedAt="2026-07-07T23:00"
      onBack={vi.fn()}
      onSaveStationSettings={extra.onSaveStationSettings}
      onSubmit={extra.onSubmit ?? vi.fn()}
      onValidate={vi.fn()}
      onValidationIssuesChange={extra.onValidationIssuesChange ?? vi.fn()}
      onValidationStateChange={vi.fn()}
      onValueChange={extra.onValueChange ?? vi.fn()}
      saveStatus="idle"
      send={{
        cancel: vi.fn(),
        confirm: vi.fn(),
        confirming: null,
        error: null,
        history: [],
        pending: null,
        repeat: false,
        request: vi.fn(),
      }}
      station={{
        icao: "TGPY",
        name: "Maurice Bishop International Airport",
        number: "78958",
        observer: "Observer",
        position: "12.0°N · 61.47°W",
      }}
      stationSettings={extra.stationSettings}
      validationStatus="invalid"
      values={extra.values ?? { report_type: "AAXX" }}
    />
  );
}

it("separates blocking errors from advisory warnings by field label", () => {
  renderWorkbook([
    { field: "wind_dir", message: "Wind direction must be 2 digits." },
    {
      field: "station_pressure",
      message: "Station pressure is reported with MSLP.",
      severity: "warning",
    },
  ]);
  expect(screen.getByRole("alert").textContent).toContain("Wind Direction");
  expect(screen.getByRole("alert").textContent).not.toContain("MSLP");
  expect(screen.getByRole("status").textContent).toContain("Station Pressure");
});

it("reads the observation summary before the identification fields", () => {
  renderWorkbook([]);

  const observationHour = screen.getByText("2026-07-07 23:00 UTC");
  const identification = screen.getByRole("columnheader", {
    name: "SECTION 0 · IDENTIFICATION",
  });

  expect(observationHour.compareDocumentPosition(identification)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING
  );
});

it("shows no issue panels when the workbook is clean", () => {
  renderWorkbook([]);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("status")).toBeNull();
});

const input = (name: string) => screen.getByLabelText(name) as HTMLInputElement;

it("advances from an empty iR to ix after one valid digit", () => {
  const onValueChange = vi.fn();
  renderWorkbook([], { onValueChange });
  const precipIndicator = input("6-Group Indicator (iR)");
  const weatherIndicator = input("7-Group Indicator (ix)");

  expect(precipIndicator.maxLength).toBe(1);
  expect(precipIndicator.inputMode).toBe("numeric");
  expect(weatherIndicator.inputMode).toBe("numeric");
  expect(precipIndicator).toHaveAccessibleDescription(
    "Enter one digit (0–4) in an empty group 5 (iR) to move to group 6 (ix)."
  );

  precipIndicator.focus();
  fireEvent.change(precipIndicator, { target: { value: "0" } });

  expect(onValueChange).toHaveBeenCalledWith("precip_indicator", "0");
  expect(weatherIndicator).toHaveFocus();
});

it("rejects invalid iR entries and multi-digit paste without moving focus", () => {
  const onValueChange = vi.fn();
  renderWorkbook([], { onValueChange });
  const precipIndicator = input("6-Group Indicator (iR)");
  precipIndicator.focus();

  fireEvent.change(precipIndicator, { target: { value: "5" } });
  fireEvent.change(precipIndicator, { target: { value: "a" } });
  fireEvent.change(precipIndicator, { target: { value: "12" } });
  expect(
    fireEvent.paste(precipIndicator, {
      clipboardData: { getData: () => "12" },
    })
  ).toBe(false);

  expect(onValueChange).not.toHaveBeenCalled();
  expect(precipIndicator).toHaveFocus();
});

it("keeps focus in iR when replacing or clearing an existing digit", () => {
  const onValueChange = vi.fn();
  renderWorkbook([], { onValueChange, values: { precip_indicator: "2" } });
  const precipIndicator = input("6-Group Indicator (iR)");
  precipIndicator.focus();

  fireEvent.change(precipIndicator, { target: { value: "3" } });
  expect(onValueChange).toHaveBeenLastCalledWith("precip_indicator", "3");
  expect(precipIndicator).toHaveFocus();

  fireEvent.change(precipIndicator, { target: { value: "" } });
  expect(onValueChange).toHaveBeenLastCalledWith("precip_indicator", "");
  expect(precipIndicator).toHaveFocus();
});

it("types visibility in kilometres and shows the calculated VV, read only", () => {
  const onValueChange = vi.fn();
  renderWorkbook([], {
    onValueChange,
    values: { report_type: "AAXX", visibility_km: "18" },
  });
  const km = input("Visibility (km) (km)");
  expect(km.value).toBe("18");
  expect(km.readOnly).toBe(false);
  fireEvent.change(km, { target: { value: "12.5" } });
  expect(onValueChange).toHaveBeenCalledWith("visibility_km", "12.5");
  const code = input("Visibility ((VV) VV), calculated");
  expect(code.value).toBe("68");
  expect(code.readOnly).toBe(true);
});

it("shows a read-only 20 in column 14 before any temperatures are entered", () => {
  renderWorkbook([], { values: {} });
  const sign = screen.getAllByLabelText(
    "Ind. & Sign (2Sn), calculated"
  )[0] as HTMLInputElement;
  expect(sign).toHaveValue("20");
  expect(sign.readOnly).toBe(true);
  expect(sign.tabIndex).toBe(-1);
});

it("calculates dew point and relative humidity from the wet bulb", () => {
  renderWorkbook([], {
    values: {
      report_type: "AAXX",
      air_temp: "0280",
      station_pressure: "0153",
      wet_bulb: "0240",
    },
  });
  const dewPoint = input("Dew Point ((T'dT'd) TdTdTd), calculated");
  expect(dewPoint.value).toBe("224");
  expect(dewPoint.readOnly).toBe(true);
  expect(
    screen.getAllByLabelText("Ind. & Sign (2Sn), calculated")[0]
  ).toHaveValue("20");
  expect(input("R.H. ((e) UUU), calculated").value).toBe("72");
  // The wet bulb itself is keyed.
  expect(input("Wet Bulb (T'dT'd)").readOnly).toBe(false);
});

it("takes the time marks of the four instrument charts", () => {
  const onValueChange = vi.fn();
  renderWorkbook([], { onValueChange });
  for (const name of [
    "Anemograph",
    "Barograph",
    "Rain recorder",
    "Thermo-hygrograph",
  ]) {
    expect(screen.getByText(name)).toBeTruthy();
  }
  fireEvent.change(input("Time mark: Barograph"), {
    target: { value: "1200" },
  });
  expect(onValueChange).toHaveBeenCalledWith("time_mark_barograph", "1200");
});

it("keys the barometer as read and the precipitation timing group", () => {
  const onValueChange = vi.fn();
  renderWorkbook([], { onValueChange });
  fireEvent.change(input("Barometer as Read (Bar.)"), {
    target: { value: "1013.2" },
  });
  expect(onValueChange).toHaveBeenCalledWith("barometer_reading", "1013.2");
  fireEvent.change(input("Precipitation Timing & Duration (909Rtdc)"), {
    target: { value: "90912" },
  });
  expect(onValueChange).toHaveBeenCalledWith("s3_group_909", "90912");
});

const STATION_78958 = {
  qfeOffsetHpa: 0.3,
  qnhOffsetHpa: 0.1,
  seaLevelOffsetHpa: 1,
  totalCorrectionHpa: 0,
};

it("puts barometer entry above the station correction in column 17", () => {
  renderWorkbook([], {
    stationSettings: STATION_78958,
    values: { barometer_reading: "1012.8" },
  });

  const reading = input("Barometer as Read (Bar.)");
  const correction = screen.getByText("0.0");
  expect(reading.readOnly).toBe(false);
  expect(reading.compareDocumentPosition(correction)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING
  );
  expect(correction.closest("td")).toHaveAccessibleName("Total Corr.");
});

it("fills the three humidity values using the two temperatures and the barometer", () => {
  renderWorkbook([], {
    stationSettings: STATION_78958,
    values: {
      air_temp: "0280",
      wet_bulb: "0240",
      barometer_reading: "1012.8",
    },
  });

  expect(input("Air Temperature (TTT)").readOnly).toBe(false);
  expect(input("Wet Bulb (T'dT'd)").readOnly).toBe(false);
  expect(input("Dew Point ((T'dT'd) TdTdTd), calculated")).toHaveValue("224");
  expect(input("R.H. ((e) UUU), calculated")).toHaveValue("72");
  expect(screen.getByText("27.0")).toBeVisible();
});

it("works the pressures out of the barometer for 78958, with no pending note", () => {
  renderWorkbook([], {
    stationSettings: STATION_78958,
    values: { air_temp: "0280", barometer_reading: "1012.8" },
  });
  expect(screen.queryByTestId("pending-settings-note")).toBeNull();
  // Groups 3 and 4 show the rule's figure until the observer keys one.
  expect(input("Station Pressure (P0P0P0P0)").placeholder).toBe("0128");
  expect(input("MSL Pressure (PPPP)").placeholder).toBe("0138");
  expect(screen.getByText("1013.1")).toBeTruthy(); // QFE
  expect(screen.getByText("1013.9")).toBeTruthy(); // QNH
  expect(screen.getByText("0.0")).toBeTruthy(); // total correction
});

it("shows dashes and names the missing amounts for a station without them", () => {
  renderWorkbook([], {
    stationSettings: { ...STATION_78958, qnhOffsetHpa: null },
    values: { air_temp: "0280", barometer_reading: "1012.8" },
  });
  expect(screen.getByTestId("pending-settings-note").textContent).toContain(
    "Pending: the QNH amount"
  );
  expect(screen.getByText("1013.1")).toBeTruthy();
  expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(1);
});

it("saves the four station amounts, leaving a blank box empty", async () => {
  const onSave = vi.fn().mockResolvedValue("saved");
  renderWorkbook([], {
    onSaveStationSettings: onSave,
    stationSettings: STATION_78958,
  });
  expect(input("QFE amount (hPa)").value).toBe("0.3");
  fireEvent.change(input("QFE amount (hPa)"), { target: { value: "0.4" } });
  fireEvent.change(input("QNH amount (hPa)"), { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
  await waitFor(() =>
    expect(onSave).toHaveBeenCalledWith({
      qfeOffsetHpa: 0.4,
      qnhOffsetHpa: null,
      seaLevelOffsetHpa: 1,
      totalCorrectionHpa: 0,
    })
  );
  await waitFor(() =>
    expect(screen.getByText("Station settings saved.")).toBeTruthy()
  );
});

it("saves the station amounts without saving the observation as a draft", async () => {
  const onSave = vi.fn().mockResolvedValue("saved");
  const onSubmit = vi.fn();
  renderWorkbook([], {
    onSaveStationSettings: onSave,
    onSubmit,
    stationSettings: STATION_78958,
  });
  fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
  await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  expect(onSubmit).not.toHaveBeenCalled();
});

it("refuses an amount that is not a number and says who may change them", async () => {
  const onSave = vi.fn().mockResolvedValue("forbidden");
  renderWorkbook([], { onSaveStationSettings: onSave, stationSettings: null });
  fireEvent.change(input("QFE amount (hPa)"), { target: { value: "high" } });
  fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "numbers only"
  );
  expect(onSave).not.toHaveBeenCalled();
  fireEvent.change(input("QFE amount (hPa)"), { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "quality control staff"
  );
});

it("shows the checked METAR, keeps the typed one and lists its warnings", () => {
  const onValueChange = vi.fn();
  renderWorkbook(
    [
      {
        field: "metar_text",
        message: "METAR QNH Q1014 differs from the observation (Q1013).",
        severity: "warning",
      },
    ],
    {
      expectedMetar: "METAR TGPY 301200Z 07015KT 9999 NSC 28/21 Q1013=",
      onValueChange,
      values: { metar_text: "07015KT Q1014" },
    }
  );
  expect(screen.getByText(EXPECTED_TEXT)).toBeTruthy();
  expect(screen.getAllByText(WARNING_TEXT).length).toBeGreaterThan(0);
  const box = screen.getByLabelText(
    "METAR or SPECI as sent"
  ) as HTMLInputElement;
  expect(box.value).toBe("07015KT Q1014");
  fireEvent.change(box, { target: { value: "x" } });
  expect(onValueChange).toHaveBeenCalledWith("metar_text", "x");
});

it("limits the typed METAR to 400 characters", () => {
  renderWorkbook([]);
  const box = screen.getByLabelText(
    "METAR or SPECI as sent"
  ) as HTMLInputElement;
  expect(box.maxLength).toBe(400);
});

it("tells the observer whether the METAR was copied", async () => {
  const writeText = vi.fn().mockResolvedValueOnce(undefined);
  Object.assign(navigator, { clipboard: { writeText } });
  renderWorkbook([], { expectedMetar: "METAR TGPY 301200Z" });
  fireEvent.click(screen.getByRole("button", { name: "Copy" }));
  expect(
    (await screen.findByRole("button", { name: "Copied" })).textContent
  ).toBe("Copied");
  expect(writeText).toHaveBeenCalledWith("METAR TGPY 301200Z");
  expect(screen.getByTestId("copy-status").textContent).toBe("Copied");

  writeText.mockRejectedValueOnce(new Error("denied"));
  fireEvent.click(screen.getByRole("button", { name: "Copied" }));
  expect(
    await screen.findByRole("button", { name: "Copy failed" })
  ).toBeTruthy();
});

it("links coding guidance beside errors and advisory notes", () => {
  renderWorkbook([
    { field: "precip_indicator", message: "Check the section" },
    {
      field: "s3_layer2_height",
      severity: "warning",
      message: "Check the height",
    },
  ]);
  expect(
    within(screen.getByRole("alert")).getByRole("link", {
      name: "WMO table 1819",
    })
  ).toHaveAttribute(
    "href",
    expect.stringContaining("about-manual-codes-volume-i1")
  );
  expect(
    within(screen.getByRole("status")).getByRole("link", {
      name: "WMO table 1677",
    })
  ).toBeVisible();
  fireEvent.click(screen.getByText("Observation coding references"));
  expect(screen.getByText(TRACE_GUIDANCE)).toBeVisible();
  expect(screen.getByText("WMO I.1 · FM 15 and FM 16")).toBeVisible();
});

it.each([
  ["00", "Main SYNOP · W1W2 over the past 6 hours"],
  ["21", "Intermediate SYNOP · W1W2 over the past 3 hours"],
  ["23", "Hourly SYNOP · W1W2 over the past hour"],
])("shows the past weather period for %s UTC", (time, hint) => {
  renderWorkbook([], { values: { time_utc: time } });
  expect(screen.getByText(hint)).toBeVisible();
});
it("does not infer a past weather period from an incomplete hour", () => {
  renderWorkbook([], { values: { time_utc: "2" } });
  expect(
    screen.queryByText("Hourly SYNOP · W1W2 over the past hour")
  ).toBeNull();
});

it("retains a negative temperature sign on an existing observation", () => {
  renderWorkbook([], { values: { air_temp: "1050" } });
  expect(
    screen.getAllByLabelText("Ind. & Sign (1Sn), calculated")[0]
  ).toHaveValue("11");
  expect(input("Air Temperature (TTT)")).toHaveValue("050");
});

it("leaves room for a wind direction in whole degrees, so that it is refused", () => {
  renderWorkbook([], { values: { wind_dir: "035" } });
  const direction = input("Wind Direction ((ddd) dd)");
  expect(direction).toHaveValue("035");
  expect(direction).toHaveAttribute("maxlength", "3");
  expect(screen.getByTitle("Not a valid code")).toBeInTheDocument();
});

it("shows no past weather hint while the hour is incomplete", () => {
  renderWorkbook([], { values: { time_utc: "1" } });
  expect(screen.queryByText(PAST_WEATHER)).toBeNull();
});

/** Every entry box of the form with a limit: its label and how much it takes. */
function limitedBoxes() {
  return screen
    .getAllByRole<HTMLInputElement>("textbox")
    .filter((box) => !box.readOnly && box.maxLength > 0)
    .filter((box) => box.closest("table") ?? box.ariaLabel?.startsWith("Time"));
}

it("refuses a paste that does not fit in any box, and never cuts it", () => {
  const onValueChange = vi.fn();
  const onValidationIssuesChange = vi.fn();
  renderWorkbook([], { onValidationIssuesChange, onValueChange });
  const boxes = limitedBoxes();
  expect(boxes.length).toBeGreaterThan(15);
  for (const box of boxes) {
    onValidationIssuesChange.mockClear();
    const tooLong = "5".repeat(box.maxLength + 1);
    const taken = fireEvent.paste(box, {
      clipboardData: { getData: () => tooLong },
    });
    expect(taken, box.ariaLabel ?? "").toBe(false);
    const update = onValidationIssuesChange.mock.calls[0]?.[0];
    expect(update([]), box.ariaLabel ?? "").toMatchObject([
      { code: "not_taken", severity: "warning" },
    ]);
  }
  expect(onValueChange).not.toHaveBeenCalled();
});

it("leaves room for a rain timing group with a digit too many", () => {
  renderWorkbook([]);
  const timing = input("Precipitation Timing & Duration (909Rtdc)");
  expect(timing).toHaveAttribute("maxlength", "8");
  expect(
    fireEvent.paste(timing, { clipboardData: { getData: () => "909123" } })
  ).toBe(true);
});

it("takes a paste over the text that it replaces", () => {
  renderWorkbook([], { values: { air_temp: "0271" } });
  const box = input("Air Temperature (TTT)") as HTMLInputElement;
  box.setSelectionRange(0, 3);
  const clipboardData = { getData: () => "284\n" };
  expect(fireEvent.paste(box, { clipboardData })).toBe(true);
  box.setSelectionRange(2, 3);
  expect(fireEvent.paste(box, { clipboardData })).toBe(false);
});

it("clears a recovered temperature together with its printed sign", () => {
  const onValueChange = vi.fn();
  renderWorkbook([], {
    onValueChange,
    values: { s3_baro_change_24h: "8012", s3_max_temp: "0295" },
  });
  fireEvent.change(input("Maximum Temperature (TxTxTx)"), {
    target: { value: "" },
  });
  expect(onValueChange).toHaveBeenLastCalledWith("s3_max_temp", "");
  // The sign of group 5 is keyed, and has its own box to clear it.
  fireEvent.change(input("24-hour Barometric Change (P24P24P24)"), {
    target: { value: "" },
  });
  expect(onValueChange).toHaveBeenLastCalledWith("s3_baro_change_24h", "8 ");
});

it("names the table of the indicator that conflicts", () => {
  renderWorkbook([
    { code: "indicator_conflict", field: "present_wx", message: "ix is 2" },
  ]);
  expect(
    screen.getByRole("link", { name: "WMO table 1860" })
  ).toBeInTheDocument();
});

it.each([
  ["", "00284"],
  ["0271", "00284"],
])(
  "keeps a digit too many in a temperature, so that it is refused (%s)",
  (held, stored) => {
    const onValueChange = vi.fn();
    renderWorkbook([], { onValueChange, values: { air_temp: held } });
    fireEvent.change(input("Air Temperature (TTT)"), {
      target: { value: "0284" },
    });
    expect(onValueChange).toHaveBeenLastCalledWith("air_temp", stored);
  }
);

it("shows every digit of a temperature with one too many", () => {
  renderWorkbook([], { values: { air_temp: "00284" } });
  expect(input("Air Temperature (TTT)")).toHaveValue("0284");
});
