import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ComponentProps } from "react";
import { useState } from "react";
import { expect, it, vi } from "vitest";
import { codedReport } from "@/test/coded-report";
import type { StationSettings } from "./eregister-derived";
import type { ValidationIssue } from "./eregister-workbook";
import { ERegisterWorkbook } from "./eregister-workbook";

const EXPECTED_TEXT = /NSC 28\/21 Q1013=/u;
const METAR_PREVIEW = /^METAR TGPY 301200Z/u;
const PAST_WEATHER = /W1W2 over the past/u;
const SIGN_BOX = /^Ind\. & Sign \([12]Sn\)/u;
const TRACE_GUIDANCE = /990 means trace/u;
const WARNING_TEXT = /Q1014 differs/u;

function workbook(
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
    earlierHour?: string;
    onStartEmpty?: () => void;
    onSubmit?: () => void;
    onCloseQuestions?: () => void;
    onOpenSign?: (column: string) => void;
    openSigns?: string[];
    onValidationIssuesChange?: ComponentProps<
      typeof ERegisterWorkbook
    >["onValidationIssuesChange"];
    onValueChange?: (key: string, value: string) => void;
    expectedMetar?: string | null;
    stationSettings?: StationSettings | null;
    values?: Record<string, string>;
  } = {}
) {
  return (
    <ERegisterWorkbook
      earlierHour={extra.earlierHour}
      expectedMetar={extra.expectedMetar}
      issues={issues.map((issue) => ({ code: "test", ...issue }))}
      metarPreview="TGPY"
      observedAt="2026-07-07T23:00"
      onBack={vi.fn()}
      onCloseQuestions={extra.onCloseQuestions ?? vi.fn()}
      onOpenSign={extra.onOpenSign ?? vi.fn()}
      onSaveStationSettings={extra.onSaveStationSettings}
      onStartEmpty={extra.onStartEmpty}
      onSubmit={extra.onSubmit ?? vi.fn()}
      onValidate={vi.fn()}
      onValidationIssuesChange={extra.onValidationIssuesChange ?? vi.fn()}
      onValidationStateChange={vi.fn()}
      onValueChange={extra.onValueChange ?? vi.fn()}
      openSigns={extra.openSigns}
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

function renderWorkbook(...args: Parameters<typeof workbook>) {
  render(workbook(...args));
}

/** The form with its values, so that one keystroke follows the other. */
function renderEntry(
  start: Record<string, string>,
  onCloseQuestions = vi.fn()
) {
  const held = { values: start };
  function Entry() {
    const [values, setValues] = useState(start);
    const [openSigns, setOpenSigns] = useState<string[]>([]);
    const [issues, setIssues] = useState<
      ComponentProps<typeof ERegisterWorkbook>["issues"]
    >([]);
    held.values = values;
    return workbook(issues, {
      onCloseQuestions,
      onOpenSign: (column) => setOpenSigns((open) => [...open, column]),
      onValidationIssuesChange: setIssues,
      onValueChange: (key, value) =>
        setValues((current) => ({ ...current, [key]: value })),
      openSigns,
      values,
    });
  }
  render(<Entry />);
  return held;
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
    "Enter one digit (0–4) in an empty column 5 (iR) to move to column 6 (ix)."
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
  expect(screen.getByText(codedReport(EXPECTED_TEXT))).toBeTruthy();
  expect(screen.getAllByText(WARNING_TEXT).length).toBeGreaterThan(0);
  const box = screen.getByLabelText(
    "METAR or SPECI as sent"
  ) as HTMLInputElement;
  expect(box.value).toBe("07015KT Q1014");
  fireEvent.change(box, { target: { value: "x" } });
  expect(onValueChange).toHaveBeenCalledWith("metar_text", "x");
});

it("wraps the METAR preview in a constrained column and preserves its text", () => {
  const message =
    "METAR TGPY 301200Z 07015KT  9999 -SHRA SCT018 BKN032 28/21 Q1013=";
  renderWorkbook([], { expectedMetar: message });

  const preview = screen.getByText(codedReport(METAR_PREVIEW));
  expect(preview.textContent).toBe(message);
  expect(within(preview).getByText("-SHRA")).toHaveClass("whitespace-nowrap");
  expect(preview).toHaveClass("whitespace-pre-wrap");
  expect(preview).not.toHaveClass("overflow-x-auto");
  expect(preview).not.toHaveClass("whitespace-nowrap");
  expect(preview.closest('[data-slot="card"]')?.parentElement).toHaveClass(
    "grid-cols-1"
  );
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
  expect(screen.getAllByLabelText("Ind. & Sign (1Sn)")[0]).toHaveValue("1");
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
    .filter((box) => !box.readOnly && box.maxLength > 0);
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

it("keeps what a box did not take listed until that same box is changed", () => {
  let issues: ValidationIssue[] = [];
  const onCloseQuestions = vi.fn();
  renderWorkbook([], {
    onCloseQuestions,
    onValidationIssuesChange: (update) => {
      issues = update(issues);
    },
    // A minus opens the sign boxes too.
    values: { air_temp: "1050", s3_max_temp: "1050", s3_min_temp: "1050" },
  });
  const boxes = limitedBoxes();
  const refuse = (box: HTMLInputElement) => {
    const text = "5".repeat(box.maxLength + 1);
    fireEvent.paste(box, { clipboardData: { getData: () => text } });
  };
  for (const box of boxes) refuse(box);
  // One line for each box, a sign and its digits apart.
  expect(issues).toHaveLength(boxes.length);
  // And every one of them closes the questions that are open.
  expect(onCloseQuestions).toHaveBeenCalledTimes(boxes.length);
  for (const [done, box] of boxes.entries()) {
    const other = box.value === "3" ? "2" : "3";
    fireEvent.change(box, { target: { value: other } });
    expect(issues, box.ariaLabel ?? "").toHaveLength(boxes.length - done - 1);
  }
});

it("leaves room for a rain timing group with a digit too many", () => {
  renderWorkbook([]);
  const timing = input("Precipitation Timing & Duration (909Rtdc)");
  expect(timing).toHaveAttribute("maxlength", "8");
  expect(
    fireEvent.paste(timing, { clipboardData: { getData: () => "909123" } })
  ).toBe(true);
});

it("counts a line break inside free text, which becomes a space", () => {
  renderWorkbook([]);
  const box = screen
    .getAllByRole<HTMLInputElement>("textbox")
    .find((one) => one.ariaLabel?.startsWith("Time mark")) as HTMLInputElement;
  const paste = (text: string) =>
    fireEvent.paste(box, { clipboardData: { getData: () => text } });
  expect(box.maxLength).toBe(16);
  expect(paste(`${"5".repeat(8)}\n${"5".repeat(8)}`)).toBe(false);
  expect(paste(`${"5".repeat(8)}\r\n${"5".repeat(7)}\n`)).toBe(true);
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

it("refuses a blank at either end of a paste beside other digits", () => {
  renderWorkbook([], { values: { air_temp: "0284" } });
  const air = input("Air Temperature (TTT)") as HTMLInputElement;
  const put = (from: number, to: number, text: string) => {
    air.setSelectionRange(from, to);
    const data = { getData: () => text };
    return fireEvent.paste(air, { clipboardData: data });
  };
  expect(air.value).toBe("284");
  // It was stored as 205.
  expect(put(1, 3, " 05")).toBe(false);
  expect(put(0, 2, "28 ")).toBe(false);
  expect(put(3, 3, " 5")).toBe(false);
  expect(put(0, 3, "28 ")).toBe(true);
  expect(put(0, 3, "285\n")).toBe(true);
  expect(put(0, 3, "285\r\n")).toBe(true);
  expect(put(1, 3, "05")).toBe(true);
  cleanup();
  renderWorkbook([], { values: { air_temp: "02" } });
  const short = input("Air Temperature (TTT)");
  for (const [text, taken] of [
    [" 5", false],
    ["5 ", false],
    ["5", true],
  ] as const) {
    const dataTransfer = { getData: () => text };
    expect(fireEvent.drop(short, { dataTransfer })).toBe(taken);
  }
});

it("refuses a pasted group with a space inside it, but not words", () => {
  renderWorkbook([], { values: {} });
  const paste = (name: string, text: string) =>
    fireEvent.paste(input(name), { clipboardData: { getData: () => text } });
  expect(paste("Air Temperature (TTT)", "1 05")).toBe(false);
  expect(paste("Air Temperature (TTT)", "284 ")).toBe(true);
  expect(paste("Wind Direction ((ddd) dd)", "1 2")).toBe(false);
  expect(paste("Visibility (km) (km)", "1 0")).toBe(false);
  expect(paste("Wind Direction ((ddd) dd)", "03\n5")).toBe(false);
  expect(paste("Wind Direction ((ddd) dd)", "03\r\n")).toBe(true);
  // A line break at the start takes a place, and the last digit would be cut.
  expect(paste("Wind Direction ((ddd) dd)", "\n035")).toBe(false);
  expect(paste("Air Temperature (TTT)", "\r\n0284")).toBe(false);
  expect(paste("Air Temperature (TTT)", "\n284")).toBe(true);
  expect(
    paste("Remarks (plain language, regional and national)", "Haze W")
  ).toBe(true);
  expect(paste("Observer (Initial)", "A B")).toBe(true);
});

it("refuses a blank before a pasted digit in a box that holds two values", () => {
  renderWorkbook([], { values: {} });
  const past = input("Past Weather (W1W2)");
  for (const [text, taken] of [
    [" 5", false],
    ["\n5", false],
    ["\t52", false],
    ["52", true],
    ["5\n", true],
  ] as const) {
    const data = { getData: () => text };
    expect(fireEvent.paste(past, { clipboardData: data })).toBe(taken);
    expect(fireEvent.drop(past, { dataTransfer: data })).toBe(taken);
  }
});

const PASTE_REFUSAL =
  /The pasted text does not fit in this box, so it was not used\. Type the value\./u;
const SPACE_REFUSAL = /A space does not fit in this box/u;

function beforeInput(
  box: HTMLInputElement,
  data: string,
  inputType: string,
  cancelable = true
) {
  return fireEvent(
    box,
    new InputEvent("beforeinput", {
      bubbles: true,
      cancelable,
      data,
      inputType,
    })
  );
}

it.each(["insertText", "insertFromPaste"])(
  "refuses an oversized native %s and counts the selection as replaced",
  (inputType) => {
    const closeQuestions = vi.fn();
    renderEntry({ wind_dir: "03" }, closeQuestions);
    const wind = input("Wind Direction ((ddd) dd)");
    wind.setSelectionRange(0, 2);
    expect(beforeInput(wind, "0123", inputType)).toBe(false);
    expect(screen.getByText(PASTE_REFUSAL)).toBeInTheDocument();
    expect(closeQuestions).toHaveBeenCalledTimes(1);
    expect(beforeInput(wind, "035", inputType)).toBe(true);
    fireEvent.input(wind, { data: "035", inputType, target: { value: "035" } });
    expect(wind.value).toBe("035");
    expect(screen.queryByText(PASTE_REFUSAL)).toBeNull();
  }
);

const METAR_PREFIX = `METAR ${"FEW010 ".repeat(55)}`;

it.each([
  ["Air Temperature (TTT)", "air_temp", "02", "028", "insertCompositionText"],
  [
    "Wind Direction ((ddd) dd)",
    "wind_dir",
    "03",
    "035",
    "insertCompositionText",
  ],
  [
    "Wind Direction ((ddd) dd)",
    "wind_dir",
    "03",
    "035",
    "insertReplacementText",
  ],
  [
    "Time mark: Barograph",
    "time_mark_barograph",
    "rain gauge",
    "rain recorder",
    "insertReplacementText",
  ],
  [
    "METAR or SPECI as sent",
    "metar_text",
    `${METAR_PREFIX}Q101`,
    `${METAR_PREFIX}Q1016=`,
    "insertReplacementText",
  ],
] as const)(
  "takes the fitting %s update with a caret and no selection",
  (label, field, previous, next, inputType) => {
    const held = renderEntry({ [field]: previous });
    const box = input(label);
    box.setSelectionRange(previous.length, previous.length);
    expect(beforeInput(box, next, inputType)).toBe(true);
    fireEvent.input(box, { data: next, inputType, target: { value: next } });
    expect(box.value).toBe(next);
    expect(held.values[field]).toBe(next);
    expect(screen.queryByText(PASTE_REFUSAL)).toBeNull();
  }
);

it.each([
  ["028 4", "02845"],
  ["02", "0284"],
])(
  "refuses oversized composition from %s when input reports %s",
  (stored, value) => {
    const held = renderEntry({ air_temp: stored });
    const box = input("Air Temperature (TTT)");
    const previous = box.value;
    box.setSelectionRange(previous.length, previous.length);
    expect(beforeInput(box, "02845", "insertCompositionText")).toBe(true);
    fireEvent.input(box, {
      data: "02845",
      inputType: "insertCompositionText",
      target: { value },
    });
    expect(box.value).toBe(previous);
    expect(held.values.air_temp).toBe(stored);
    expect(screen.getByText(PASTE_REFUSAL)).toBeInTheDocument();
  }
);

it("takes a group that a phone keyboard composes digit by digit, then refuses one too many", () => {
  const held = renderEntry({ air_temp: "" });
  const box = input("Air Temperature (TTT)");
  const compose = (data: string) => {
    box.setSelectionRange(box.value.length, box.value.length);
    fireEvent.compositionUpdate(box, { data });
    // A browser cannot be stopped here, so the box may hold the new text at first.
    beforeInput(box, data, "insertCompositionText", false);
    fireEvent.input(box, {
      data,
      inputType: "insertCompositionText",
      isComposing: true,
      target: { value: data },
    });
  };
  fireEvent.compositionStart(box, { data: "" });
  for (const text of ["0", "02", "028", "0284"]) {
    compose(text);
    expect(box.value).toBe(text);
  }
  // The register keeps a digit too many apart, because nobody entered a sign.
  expect(held.values.air_temp).toBe("028 4");
  expect(screen.queryByText(PASTE_REFUSAL)).toBeNull();
  compose("02845");
  fireEvent.compositionEnd(box, { data: "02845" });
  expect(box.value).toBe("0284");
  expect(held.values.air_temp).toBe("028 4");
  expect(screen.getByText(PASTE_REFUSAL)).toBeInTheDocument();
});

it("refuses a suggested word that the browser has already cut to the size of the box", () => {
  const held = renderEntry({ wind_dir: "07" });
  const wind = input("Wind Direction ((ddd) dd)");
  // Chromium offers the whole word in beforeinput and puts in only what fits.
  wind.setSelectionRange(0, 2);
  beforeInput(wind, "07014", "insertCompositionText", false);
  fireEvent.input(wind, {
    data: "070",
    inputType: "insertCompositionText",
    target: { value: "070" },
  });
  expect(wind.value).toBe("07");
  expect(held.values.wind_dir).toBe("07");
  expect(screen.getByText(PASTE_REFUSAL)).toBeInTheDocument();
});

it.each(["insertCompositionText", "insertReplacementText"])(
  "refuses a blank in grouped %s before it reaches the box",
  (inputType) => {
    renderEntry({ wind_dir: "03" });
    const wind = input("Wind Direction ((ddd) dd)");
    wind.setSelectionRange(2, 2);
    expect(beforeInput(wind, "0 3", inputType)).toBe(false);
    expect(wind.value).toBe("03");
    expect(screen.getByText(SPACE_REFUSAL)).toBeInTheDocument();
  }
);

it("keeps the previous value after an oversized noncancelable insertion", () => {
  renderEntry({ wind_dir: "03" });
  const wind = input("Wind Direction ((ddd) dd)");
  wind.setSelectionRange(0, 2);
  expect(beforeInput(wind, "0123", "insertCompositionText", false)).toBe(true);
  fireEvent.input(wind, {
    data: "0123",
    inputType: "insertCompositionText",
    target: { value: "0123" },
  });
  expect(wind.value).toBe("03");
  expect(screen.getByText(PASTE_REFUSAL)).toBeInTheDocument();
  wind.setSelectionRange(2, 2);
  expect(beforeInput(wind, "5", "insertText")).toBe(true);
  fireEvent.input(wind, {
    data: "5",
    inputType: "insertText",
    target: { value: "035" },
  });
  expect(wind.value).toBe("035");
});

it("keeps the previous value when only input reports text cut to the box limit", () => {
  renderEntry({ wind_dir: "0" });
  const wind = input("Wind Direction ((ddd) dd)");
  fireEvent.input(wind, {
    data: "123",
    inputType: "insertText",
    target: { value: "012" },
  });
  expect(wind.value).toBe("0");
  expect(screen.getByText(PASTE_REFUSAL)).toBeInTheDocument();
});

it.each([
  ["Past Weather (W1W2)", " 52"],
  ["Past Weather (W1W2)", "5 2"],
  ["Past Weather (W1W2)", "52 "],
  ["Air Temperature (TTT)", "28\t4"],
])(
  "reports a blank in %s (%j) and keeps the digits in their fields",
  (label, value) => {
    const start = { air_temp: "0284", past_wx_1: "5", past_wx_2: "2" };
    const held = renderEntry(start);
    const box = input(label);
    const previous = box.value;
    fireEvent.change(box, { target: { value } });
    expect(held.values).toEqual(start);
    expect(box.value).toBe(previous);
    expect(screen.getByText(SPACE_REFUSAL)).toBeInTheDocument();
  }
);

it("allows deletions in legacy Past Weather while keeping each digit in its group", () => {
  const held = renderEntry({ past_wx_1: "5", past_wx_2: "5  " });
  const past = input("Past Weather (W1W2)");
  fireEvent.input(past, {
    inputType: "deleteContentForward",
    target: { value: "5  ", selectionStart: 0, selectionEnd: 0 },
  });
  expect(past.value).toBe("5  ");
  expect(held.values).toEqual({ past_wx_1: "", past_wx_2: "5  " });

  fireEvent.input(past, {
    inputType: "deleteContentBackward",
    target: { value: "5 ", selectionStart: 2, selectionEnd: 2 },
  });
  expect(past.value).toBe("5 ");
  expect(held.values).toEqual({ past_wx_1: "", past_wx_2: "5 " });
  expect(screen.queryByText(SPACE_REFUSAL)).toBeNull();
});

it("refuses a native single space in Past Weather and keeps spaces in text boxes", () => {
  renderEntry({ past_wx_1: "5", past_wx_2: "2" });
  const past = input("Past Weather (W1W2)");
  past.setSelectionRange(1, 1);
  expect(beforeInput(past, " ", "insertText")).toBe(false);
  expect(past.value).toBe("52");
  for (const [label, value] of [
    ["Remarks (plain language, regional and national)", "Haze W"],
    ["Special Phenomena (9SpSpspsp)", "90403 93205"],
    ["Observer (Initial)", "A B"],
    ["METAR or SPECI as sent", "METAR TGPY"],
  ] as const) {
    const box = input(label);
    expect(beforeInput(box, value, "insertText")).toBe(true);
    fireEvent.input(box, {
      data: value,
      inputType: "insertText",
      target: { value },
    });
    expect(box.value).toBe(value);
  }
});

it("takes several groups in Special Phenomena, but one group 909 above it", () => {
  renderWorkbook([], { values: {} });
  const several = input("Special Phenomena (9SpSpspsp)");
  const timing = input("Precipitation Timing & Duration (909Rtdc)");
  const paste = (box: HTMLElement, text: string) =>
    fireEvent.paste(box, { clipboardData: { getData: () => text } });
  const drop = (box: HTMLElement, text: string) =>
    fireEvent.drop(box, { dataTransfer: { getData: () => text } });
  for (const put of [paste, drop]) {
    expect(put(several, "90403 93205")).toBe(true);
    expect(put(timing, "909 12")).toBe(false);
  }
});

it("leaves the full keyboard for the wind direction, which can be //", () => {
  renderWorkbook([]);
  expect(input("Wind Direction ((ddd) dd)").inputMode).toBe("");
});

it("does not count selected text as replaced when text is dropped", () => {
  renderWorkbook([], { values: { air_temp: "0271" } });
  const box = input("Air Temperature (TTT)") as HTMLInputElement;
  box.setSelectionRange(0, 3);
  const dataTransfer = { getData: () => "284" };
  expect(fireEvent.drop(box, { dataTransfer })).toBe(false);
  dataTransfer.getData = () => "2";
  expect(fireEvent.drop(box, { dataTransfer })).toBe(true);
});

it("takes as many characters for the visibility as the register", () => {
  renderWorkbook([]);
  expect(input("Visibility (km) (km)")).toHaveAttribute("maxlength", "6");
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

/** One step in the box: characters typed one by one, or what the key does. */
function step(box: HTMLInputElement, action: string) {
  const put = (value: string) => fireEvent.change(box, { target: { value } });
  if (action === "backspace") put(box.value.slice(0, -1));
  else if (action === "clear") put("");
  else if (action.startsWith("paste ")) {
    const text = action.slice("paste ".length);
    box.setSelectionRange(0, box.value.length);
    const clipboardData = { getData: () => text };
    if (fireEvent.paste(box, { clipboardData })) put(text);
  } else if (action.startsWith("over ")) {
    // The whole reading is selected and typed over.
    const digits = action.slice("over ".length);
    put(digits.charAt(0));
    for (const digit of digits.slice(1)) put(box.value + digit);
  } else {
    for (const digit of action) {
      if (box.value.length < box.maxLength) put(box.value + digit);
    }
  }
}

const NEW_HOUR = "";
const PLUS_DRAFT = "0284";
const PLAIN_DRAFT = "284";
const MINUS_DRAFT = "1050";
const NOT_MADE = "////";

it.each<[string, string[], string, string]>([
  // A new hour: no sign is ever stored that nobody entered.
  [NEW_HOUR, ["284"], "284", "284"],
  [NEW_HOUR, ["0284"], "0284", "028 4"],
  [NEW_HOUR, ["0284", "backspace"], "028", "028"],
  [NEW_HOUR, ["2845", "backspace"], "284", "284"],
  [NEW_HOUR, ["284", "backspace"], "28", "28"],
  [NEW_HOUR, ["2845", "clear"], "", ""],
  [NEW_HOUR, ["2845", "clear", "271"], "271", "271"],
  [NEW_HOUR, ["paste 284"], "284", "284"],
  [NEW_HOUR, ["paste 0284"], "0284", "028 4"],
  [NEW_HOUR, ["paste 0284", "backspace"], "028", "028"],
  [NEW_HOUR, ["paste 02841"], "", ""],
  // A reading that was not made is stored as it was put in, and has no sign.
  [NEW_HOUR, ["/"], "/", "/"],
  [NEW_HOUR, ["///"], "///", "///"],
  [NEW_HOUR, ["////"], "////", "////"],
  [NEW_HOUR, ["paste ////"], "////", "////"],
  [NEW_HOUR, ["////", "over 284"], "284", "284"],
  [NOT_MADE, ["backspace"], "///", "///"],
  [NOT_MADE, ["clear"], "", ""],
  [PLUS_DRAFT, ["over ////"], "////", "////"],
  [PLUS_DRAFT, ["paste ///"], "///", "///"],
  [PLAIN_DRAFT, ["over ////"], "////", "////"],
  // Slashes with a minus or a digit are refused.
  [MINUS_DRAFT, ["over ////"], "////", "1////"],
  [NEW_HOUR, ["28//"], "28//", "28/ /"],
  // The ends of what the register takes, and zero.
  [NEW_HOUR, ["500"], "500", "500"],
  [NEW_HOUR, ["000"], "000", "000"],
  ["1100", ["over 099"], "099", "1099"],
  // A draft above zero, with its sign and without it.
  [PLUS_DRAFT, ["5"], "2845", "02845"],
  [PLUS_DRAFT, ["5", "backspace"], "284", "0284"],
  [PLUS_DRAFT, ["backspace"], "28", "0 28"],
  [PLUS_DRAFT, ["backspace", "5"], "285", "0285"],
  [PLUS_DRAFT, ["clear"], "", ""],
  [PLUS_DRAFT, ["clear", "271"], "271", "271"],
  [PLUS_DRAFT, ["over 271"], "271", "0271"],
  [PLUS_DRAFT, ["paste 271"], "271", "0271"],
  [PLUS_DRAFT, ["paste 02711"], "284", "0284"],
  [PLAIN_DRAFT, ["5"], "2845", "284 5"],
  [PLAIN_DRAFT, ["5", "backspace"], "284", "284"],
  [PLAIN_DRAFT, ["clear", "0"], "0", "0"],
  // A draft below zero: the minus stays until somebody changes it.
  [MINUS_DRAFT, ["1"], "0501", "10501"],
  [MINUS_DRAFT, ["1", "backspace"], "050", "1050"],
  [MINUS_DRAFT, ["backspace"], "05", "1 05"],
  [MINUS_DRAFT, ["clear"], "", "1 "],
  [MINUS_DRAFT, ["clear", "051"], "051", "1051"],
  [MINUS_DRAFT, ["over 051"], "051", "1051"],
  [MINUS_DRAFT, ["paste 051"], "051", "1051"],
  // A pasted tab or hard space leaves the reading intact.
  [PLUS_DRAFT, ["paste 28\t"], "284", PLUS_DRAFT],
  [MINUS_DRAFT, ["paste 05\u00a0"], "050", MINUS_DRAFT],
  [MINUS_DRAFT, ["paste 10511"], "050", "1050"],
])(
  "keeps sign and digits together: %j then %j shows %j and stores %j",
  (start, actions, shown, stored) => {
    for (const [key, label] of [
      ["air_temp", "Air Temperature (TTT)"],
      ["s3_max_temp", "Maximum Temperature (TxTxTx)"],
      ["s3_min_temp", "Minimum Temperature (TnTnTn)"],
    ] as const) {
      const held = renderEntry({ [key]: start });
      const box = input(label) as HTMLInputElement;
      for (const action of actions) step(box, action);
      expect(box.value, key).toBe(shown);
      expect(held.values[key], key).toBe(stored);
      cleanup();
    }
  }
);

it.each<[string, string[], string, string]>([
  ["", ["0123"], "0123", "012 3"],
  ["", ["0123", "backspace"], "012", "012"],
  ["", ["////"], "////", "////"],
  ["8012", ["clear", "////"], "////", "8////"],
  ["8012", ["3", "backspace"], "012", "8012"],
  ["8012", ["clear", "015"], "015", "8015"],
])(
  "never invents the sign of group 5: %j then %j shows %j and stores %j",
  (start, actions, shown, stored) => {
    const held = renderEntry({ s3_baro_change_24h: start });
    const box = input(
      "24-hour Barometric Change (P24P24P24)"
    ) as HTMLInputElement;
    for (const action of actions) step(box, action);
    expect(box.value).toBe(shown);
    expect(held.values.s3_baro_change_24h).toBe(stored);
  }
);

it("lets somebody take a minus away, and bring it back", () => {
  const held = renderEntry({ air_temp: MINUS_DRAFT });
  const sign = screen.getAllByLabelText(
    "Ind. & Sign (1Sn)"
  )[0] as HTMLInputElement;
  expect(sign).toHaveValue("1");
  expect(sign).not.toHaveAttribute("readonly");
  fireEvent.change(sign, { target: { value: "" } });
  expect(held.values.air_temp).toBe("050");
  fireEvent.change(sign, { target: { value: "1" } });
  expect(held.values.air_temp).toBe(MINUS_DRAFT);
  step(input("Air Temperature (TTT)") as HTMLInputElement, "clear");
  fireEvent.change(sign, { target: { value: "" } });
  expect(held.values.air_temp).toBe("");
});

it("closes the box of a minus when an empty hour is started", () => {
  function Entry() {
    const [values, setValues] = useState<Record<string, string>>({
      air_temp: MINUS_DRAFT,
    });
    return workbook([], {
      earlierHour: "2026-07-07T22:00",
      onStartEmpty: () => setValues({}),
      onValueChange: (key, value) =>
        setValues((current) => ({ ...current, [key]: value })),
      values,
    });
  }
  render(<Entry />);
  const [sign] = screen.getAllByLabelText("Ind. & Sign (1Sn)");
  fireEvent.change(sign as HTMLInputElement, { target: { value: "" } });
  expect(sign).not.toHaveAttribute("readonly");
  fireEvent.click(
    screen.getByRole("button", { name: "Start 23:00 UTC empty" })
  );
  for (const box of screen.getAllByLabelText(SIGN_BOX)) {
    expect(box).toHaveAttribute("readonly");
  }
});

it("keeps the printed sign of a new hour and of the dew point fixed", () => {
  renderEntry({ air_temp: "284", dew_point: MINUS_DRAFT });
  for (const box of screen.getAllByLabelText(SIGN_BOX)) {
    expect(box).toHaveAttribute("readonly");
  }
});

it("counts the typed METAR as part of the form, and Enter in it saves nothing", () => {
  const onSubmit = vi.fn();
  renderWorkbook([], {
    onSubmit,
    values: { metar_text: "METAR TGPY", report_type: "AAXX" },
  });
  const box = screen.getByLabelText<HTMLInputElement>("METAR or SPECI as sent");
  const form = document.querySelector("form");
  expect(form?.contains(box)).toBe(false);
  expect(box.form).toBe(form);
  expect(fireEvent.keyDown(box, { key: "Enter" })).toBe(false);
  expect(onSubmit).not.toHaveBeenCalled();
});
