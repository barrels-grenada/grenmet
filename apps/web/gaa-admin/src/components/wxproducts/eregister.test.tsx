import { NOT_SENT } from "@barrelsgd/ui/lib/not-sent";
import { onlineManager } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  accept: vi.fn(),
  access: vi.fn(),
  change: null as object | null,
  correct: vi.fn(),
  create: vi.fn(),
  email: vi.fn(),
  publish: vi.fn(),
  reject: vi.fn(),
  sends: vi.fn(),
  list: vi.fn(),
  settings: vi.fn(),
  putSending: vi.fn(),
  putSettings: vi.fn(),
  user: { email: "obs@test", full_name: "Test Observer", id: "user-me" },
  validate: vi.fn(),
  refused: vi.fn(),
  waits: vi.fn(),
  whoIsSignedIn: vi.fn(),
}));

// Stands for the client that names the account of the page (tested in account-changed.test.tsx).
vi.mock("@/lib/page-account-client", () => ({
  checkIfRefused: mocks.refused,
  useAccountChange: () => mocks.change,
  useAccountClient: () => "page-client",
  waitForAccount: mocks.waits,
}));
vi.mock("@barrelsgd/api-client", () => ({
  // eregister-send builds its background poll client at import time.
  createClient: () => ({ interceptors: { request: { use: vi.fn() } } }),
  authGetUserMe: mocks.whoIsSignedIn,
  eregisterListRegisterObservations: mocks.list,
  eregisterCreateRegisterObservation: mocks.create,
  eregisterValidateSynopObservation: mocks.validate,
  eregisterEmailRegisterObservation: mocks.email,
  eregisterPublishRegisterObservation: mocks.publish,
  eregisterListObservationSends: mocks.sends,
  eregisterAcceptRegisterObservation: mocks.accept,
  eregisterRejectRegisterObservation: mocks.reject,
  eregisterReopenRegisterObservation: vi.fn(),
  eregisterReviewRegisterObservation: vi.fn(),
  eregisterCorrectRegisterObservation: mocks.correct,
  eregisterGetStationSettings: mocks.settings,
  eregisterPutStationSettings: mocks.putSettings,
  eregisterPutStationSending: mocks.putSending,
  useAuthGetEffectiveAccess: () => mocks.access(),
}));
vi.mock("@barrelsgd/auth", () => ({
  useSessionUser: () => mocks.user,
}));

import { OLD_REGISTER_PAGE } from "@/lib/page-account";
import { codedReport } from "@/test/coded-report";
import { ERegister, STATION } from "./eregister";

const UNAVAILABLE_NOTE = /The eRegister service is unavailable/u;
const NO_ACCESS_NOTE = /Ask an administrator for the eRegister observer role/u;
const ISO_START = /^\d{4}-\d{2}-\d{2}T/u;
const DAILY_NOTE = /Daily summaries are not connected/u;

// Sample rows the page used to show as if they were recorded.
const SAMPLE_TEXT = /AAXX 07234|AAXX 07224|Sample data|Recorded/u;

const QUEUED = {
  id: "s1",
  queued_at: "2026-11-08T12:00:00Z",
  recipients: 2,
  status: "queued",
  target: "wis2",
};

const ME = mocks.user;
/** What the web server says when the page asks who is signed in. */
const signedIn = (id: string) =>
  mocks.whoIsSignedIn.mockResolvedValue({ data: { id } });

beforeEach(() => {
  mocks.user = ME;
  mocks.change = null;
  mocks.whoIsSignedIn.mockReset();
  signedIn(ME.id);
  localStorage.clear();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-08T12:10:00Z"));
  mocks.list.mockReset();
  mocks.settings.mockReset();
  mocks.putSettings.mockReset();
  mocks.validate.mockReset();
  mocks.create.mockReset();
  mocks.accept.mockReset();
  mocks.reject.mockReset();
  mocks.correct.mockReset();
  mocks.email.mockReset();
  mocks.publish.mockReset();
  mocks.sends.mockReset();
  mocks.sends.mockResolvedValue({ data: { sends: [QUEUED] } });
  mocks.settings.mockReturnValue(new Promise(() => undefined));
  mocks.access.mockReturnValue({
    data: { is_superuser: true, permission_keys: [] },
  });
});
afterEach(() => {
  vi.useRealTimers();
  // Whatever a test did: no write may go out without the account of the page.
  const { accept, correct, create, email, publish, reject } = mocks;
  const { putSending, putSettings, validate } = mocks;
  const writes = [accept, correct, create, email, publish, reject, validate];
  for (const write of [...writes, putSending, putSettings]) {
    for (const [options] of write.mock.calls) {
      expect(options.client).toBe("page-client");
    }
  }
});

it("shows loading placeholders and no sample rows while the read is pending", () => {
  mocks.list.mockReturnValue(new Promise(() => undefined));
  render(<ERegister keepsTyped />);

  expect(screen.getByText("Loading…")).toBeTruthy();
  expect(screen.getByText("Loading SYNOP reports…")).toBeTruthy();
  expect(document.body.textContent).not.toMatch(SAMPLE_TEXT);
});

it("shows an error state, never sample observations, when the register is unavailable", async () => {
  mocks.list.mockResolvedValue({ data: undefined, error: { detail: "down" } });
  render(<ERegister keepsTyped />);

  await waitFor(() => expect(screen.getByText(UNAVAILABLE_NOTE)).toBeTruthy());
  expect(screen.getByText("Unavailable")).toBeTruthy();
  expect(
    screen.getByText(
      "SYNOP reports are unavailable. The register service did not respond.",
      { exact: false }
    )
  ).toBeTruthy();
  expect(document.body.textContent).not.toMatch(SAMPLE_TEXT);
});

it("keeps the register and aviation reports gated when the SYNOP read is refused", async () => {
  const metar = { ...SAVED, kind: "METAR", raw_tac: "METAR trial reading" };
  mocks.list.mockImplementation(({ query }) =>
    Promise.resolve(
      query.kind === "METAR"
        ? { data: { observations: [metar] } }
        : {
            error: { detail: "Insufficient permission for this operation" },
            response: { status: 403 },
          }
    )
  );
  render(<ERegister keepsTyped />);

  await waitFor(() => expect(screen.getByText(NO_ACCESS_NOTE)).toBeTruthy());
  expect(screen.getByText("No register access")).toBeTruthy();
  expect(screen.queryByText(UNAVAILABLE_NOTE)).toBeNull();
  expect(document.body.textContent).not.toMatch(SAMPLE_TEXT);

  fireEvent.click(screen.getByRole("tab", { name: "METAR" }));
  expect(
    screen.getByText("METAR reports are shown to register staff only.")
  ).toBeTruthy();
  expect(document.body).not.toHaveTextContent(metar.raw_tac);
});

it("says no observations are saved when the live read is empty", async () => {
  mocks.list.mockResolvedValue({
    data: { observations: [] },
    error: undefined,
  });
  render(<ERegister keepsTyped />);

  await waitFor(() =>
    expect(screen.getByText("No saved observations yet")).toBeTruthy()
  );
  expect(screen.getByText("No SYNOP reports recorded.")).toBeTruthy();
  expect(document.body.textContent).not.toMatch(SAMPLE_TEXT);
  expect(screen.getByText(DAILY_NOTE)).toBeTruthy();
});

const METAR_UNAVAILABLE =
  "METAR reports are unavailable. The register service did not respond.";

it.each([
  { failure: "service error", status: 503, message: METAR_UNAVAILABLE },
  {
    failure: "permission refusal",
    status: 403,
    message: "METAR reports are shown to register staff only.",
  },
  { failure: "rejected request", status: null, message: METAR_UNAVAILABLE },
  { failure: "non-register response", status: 200, message: METAR_UNAVAILABLE },
])(
  "preserves SYNOP and a genuinely empty SPECI tab after a METAR $failure",
  async ({ status, message }) => {
    const synop = { ...SAVED, raw_tac: "AAXX trial reading" };
    mocks.list.mockImplementation(({ query }) => {
      if (query.kind === "METAR") {
        if (status === 200) {
          return Promise.resolve({
            data: "Service status page",
            response: { status },
          });
        }
        return status === null
          ? Promise.reject(new TypeError("METAR request failed"))
          : Promise.resolve({
              error: { detail: "METAR read failed" },
              response: { status },
            });
      }
      return Promise.resolve({
        data: {
          observations:
            query.kind === "SYNOP" && query.limit === 24 ? [synop] : [],
        },
      });
    });
    render(<ERegister keepsTyped />);

    const synopPanel = screen.getByRole("tabpanel", { name: "SYNOP" });
    expect(
      await within(synopPanel).findByText(codedReport(synop.raw_tac))
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "METAR" }));
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.queryByText("No METAR reports recorded.")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "SPECI" }));
    expect(await screen.findByText("No SPECI reports recorded.")).toBeTruthy();
  }
);

it("names the missing pressure amounts for a station without them", async () => {
  mocks.list.mockResolvedValue({
    data: { observations: [] },
    error: undefined,
  });
  mocks.settings.mockResolvedValue({
    data: {
      pending: ["qfe_offset_hpa"],
      qfe_offset_hpa: null,
      qnh_offset_hpa: 0.1,
      sea_level_offset_hpa: 1,
      station_id: "78958",
      total_correction_hpa: 0,
    },
  });
  render(<ERegister keepsTyped />);

  await waitFor(() =>
    expect(screen.getByTestId("pending-settings-note").textContent).toContain(
      "Pending: the QFE amount"
    )
  );
});

it("shows no pending note for 78958, whose amounts are all set", async () => {
  mocks.list.mockResolvedValue({
    data: { observations: [] },
    error: undefined,
  });
  mocks.settings.mockResolvedValue({
    data: {
      pending: [],
      qfe_offset_hpa: 0.3,
      qnh_offset_hpa: 0.1,
      sea_level_offset_hpa: 1,
      station_id: "78958",
      total_correction_hpa: 0,
    },
  });
  render(<ERegister keepsTyped />);

  await waitFor(() => expect(mocks.settings).toHaveBeenCalled());
  await waitFor(() =>
    expect(screen.getByText("No saved observations yet")).toBeTruthy()
  );
  expect(screen.queryByTestId("pending-settings-note")).toBeNull();
});

it("warns when the station's sending switch is off (#4263)", async () => {
  mocks.list.mockResolvedValue({
    data: { observations: [] },
    error: undefined,
  });
  mocks.settings.mockResolvedValue({
    data: {
      pending: [],
      qfe_offset_hpa: 0.3,
      qnh_offset_hpa: 0.1,
      sea_level_offset_hpa: 1,
      sends_enabled: false,
      station_id: "78958",
      total_correction_hpa: 0,
    },
  });
  render(<ERegister keepsTyped />);

  const banner = await screen.findByTestId("sends-off-banner");
  expect(banner.getAttribute("role")).toBe("alert");
  expect(banner.textContent).toContain("Sending is switched off");
});

it.each([
  ["is refused", () => mocks.settings.mockResolvedValue({ error: {} })],
  ["fails", () => mocks.settings.mockRejectedValue(new Error("offline"))],
])(
  "says the sending switch is not known when reading it %s (#3041)",
  async (_, setUp) => {
    mocks.list.mockResolvedValue({
      data: { observations: [] },
      error: undefined,
    });
    mocks.access.mockReturnValue({
      data: {
        is_superuser: false,
        permission_keys: ["eregister.observe", "eregister.stations.sending"],
      },
    });
    setUp();
    render(<ERegister keepsTyped />);

    const banner = await screen.findByTestId("sends-unknown-banner");
    expect(banner.getAttribute("role")).toBe("alert");
    expect(screen.getByTestId("sending-state").textContent).toContain(
      "could not be read"
    );
    expect(screen.queryByTestId("sends-off-banner")).toBeNull();
  }
);

it("says the switch is not known when the saved observations fail too (#3041)", async () => {
  mocks.list.mockRejectedValue(new Error("offline"));
  mocks.settings.mockRejectedValue(new Error("offline"));
  render(<ERegister keepsTyped />);

  expect(await screen.findByTestId("sends-unknown-banner")).toBeTruthy();
});

const SWITCH_SETTINGS = {
  pending: [],
  qfe_offset_hpa: 0.3,
  qnh_offset_hpa: 0.1,
  sea_level_offset_hpa: 1,
  station_id: "78958",
  total_correction_hpa: 0,
};

it.each([
  ["refused", () => mocks.putSending.mockResolvedValue({ error: {} })],
  ["cut off", () => mocks.putSending.mockRejectedValue(new Error("offline"))],
])(
  "reads the switch again when a change is %s, because it can have been saved (#3041)",
  async (_, setUp) => {
    mocks.list.mockResolvedValue({
      data: { observations: [] },
      error: undefined,
    });
    mocks.access.mockReturnValue({
      data: {
        is_superuser: false,
        permission_keys: ["eregister.observe", "eregister.stations.sending"],
      },
    });
    mocks.settings
      .mockResolvedValueOnce({
        data: { ...SWITCH_SETTINGS, sends_enabled: true },
      })
      .mockResolvedValueOnce({
        data: { ...SWITCH_SETTINGS, sends_enabled: false },
      });
    setUp();
    render(<ERegister keepsTyped />);

    fireEvent.click(
      await screen.findByRole("button", { name: "Turn sending off" })
    );
    fireEvent.click(screen.getByRole("button", { name: "Turn off sending" }));

    expect(await screen.findByTestId("sends-off-banner")).toBeTruthy();
    expect(screen.getByTestId("sending-state").textContent).toContain("off");
    expect((await screen.findByTestId("sending-result")).textContent).toContain(
      "Check the state above"
    );
  }
);

const FIRST_SEND_HOUR = "2027-01-01T12:00:00Z";
const NEXT_SEND_HOUR = "2027-01-01T13:00:00Z";

function switchReading(sendFrom: string, sendsEnabled = false) {
  return {
    data: {
      ...SWITCH_SETTINGS,
      send_from: sendFrom,
      sends_enabled: sendsEnabled,
      station_id: STATION.number,
    },
  };
}

async function openTurnOn() {
  fireEvent.click(
    await screen.findByRole("button", { name: "Turn sending on" })
  );
}

async function confirmTurnOn() {
  const confirm = screen.getByRole<HTMLButtonElement>("button", {
    name: "Turn on sending",
  });
  await waitFor(() => expect(confirm.disabled).toBe(false));
  fireEvent.click(confirm);
}

it("sends the read hour and refreshes the unchanged switch after a 409", async () => {
  mocks.settings
    .mockResolvedValueOnce(switchReading(FIRST_SEND_HOUR))
    .mockResolvedValueOnce(switchReading(FIRST_SEND_HOUR))
    .mockResolvedValueOnce(switchReading(NEXT_SEND_HOUR));
  mocks.putSending.mockResolvedValue({
    error: { detail: "Switch sending off before changing the first hour." },
    response: { status: 409 },
  });
  render(<ERegister keepsTyped />);

  await openTurnOn();
  await confirmTurnOn();

  expect(mocks.putSending).toHaveBeenCalledWith({
    body: {
      enabled: true,
      expected_send_from: FIRST_SEND_HOUR,
      send_from: FIRST_SEND_HOUR,
    },
    client: "page-client",
    path: { station_id: STATION.number },
    throwOnError: false,
  });
  expect((await screen.findByTestId("sending-result")).textContent).toContain(
    "Nothing was changed. Check the current setting above and try again."
  );
  expect(mocks.settings).toHaveBeenCalledTimes(3);
  expect(screen.getByTestId("sending-first-hour").textContent).toContain(
    "13:00"
  );
  expect(screen.getByRole("button", { name: "Turn sending on" })).toBeTruthy();
});

it.each(["cancelled", "reopened", "saved", "another station"] as const)(
  "ignores a late sending read when the dialog is %s",
  async (stage) => {
    const originalStation = STATION.number;
    const old = Promise.withResolvers<ReturnType<typeof switchReading>>();
    mocks.settings
      .mockResolvedValueOnce(switchReading(FIRST_SEND_HOUR))
      .mockReturnValueOnce(old.promise)
      .mockResolvedValue(switchReading(NEXT_SEND_HOUR));
    mocks.putSending.mockResolvedValue(switchReading(NEXT_SEND_HOUR, true));

    const page = render(<ERegister keepsTyped />);
    try {
      await openTurnOn();
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      if (stage === "reopened" || stage === "saved") {
        await openTurnOn();
        await waitFor(() =>
          expect(
            screen.getByTestId("sending-first-hour").textContent
          ).toContain("13:00")
        );
      }
      if (stage === "saved") {
        await confirmTurnOn();
        await screen.findByRole("button", { name: "Turn sending off" });
      }
      if (stage === "another station") {
        STATION.number = "99999";
        mocks.settings.mockResolvedValue(switchReading(NEXT_SEND_HOUR));
        page.rerender(<ERegister keepsTyped />);
      }
      await act(async () => old.resolve(switchReading("2027-01-01T11:00:00Z")));
      const firstHour = stage === "cancelled" ? "12:00" : "13:00";
      expect(screen.getByTestId("sending-first-hour").textContent).toContain(
        firstHour
      );
      expect(
        screen.getByRole("button", {
          name: stage === "saved" ? "Turn sending off" : "Turn sending on",
          hidden: stage === "reopened",
        })
      ).toBeTruthy();
    } finally {
      STATION.number = originalStation;
    }
  }
);

it("shows the sending switch only to an account with the sending key", async () => {
  mocks.list.mockResolvedValue({
    data: { observations: [] },
    error: undefined,
  });
  mocks.access.mockReturnValue({
    data: {
      is_superuser: false,
      permission_keys: ["eregister.observe", "eregister.stations.manage"],
    },
  });
  const { unmount } = render(<ERegister keepsTyped />);
  await waitFor(() =>
    expect(screen.getByText("No saved observations yet")).toBeTruthy()
  );
  expect(screen.queryByTestId("sending-state")).toBeNull();
  unmount();

  mocks.access.mockReturnValue({
    data: {
      is_superuser: false,
      permission_keys: ["eregister.observe", "eregister.stations.sending"],
    },
  });
  render(<ERegister keepsTyped />);
  expect(await screen.findByTestId("sending-state")).toBeTruthy();
});

it("turns sending off through the generated client after the confirm dialog", async () => {
  mocks.list.mockResolvedValue({
    data: { observations: [] },
    error: undefined,
  });
  mocks.settings.mockResolvedValue({
    data: { sends_enabled: true, station_id: "78958", pending: [] },
  });
  mocks.putSending.mockResolvedValue({
    data: { sends_enabled: false, station_id: "78958", pending: [] },
  });
  render(<ERegister keepsTyped />);

  const turnOff = await screen.findByRole<HTMLButtonElement>("button", {
    name: "Turn sending off",
  });
  // Disabled until the switch has been read.
  await waitFor(() => expect(turnOff.disabled).toBe(false));
  fireEvent.click(turnOff);
  expect(mocks.putSending).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Turn off sending" }));

  await waitFor(() =>
    expect(mocks.putSending).toHaveBeenCalledWith({
      body: { enabled: false },
      client: "page-client",
      path: { station_id: "78958" },
      throwOnError: false,
    })
  );
  expect(await screen.findByTestId("sends-off-banner")).toBeTruthy();
});

it("shows no sending warning while the switch is on", async () => {
  mocks.list.mockResolvedValue({
    data: { observations: [] },
    error: undefined,
  });
  mocks.settings.mockResolvedValue({
    data: {
      pending: [],
      qfe_offset_hpa: 0.3,
      qnh_offset_hpa: 0.1,
      sea_level_offset_hpa: 1,
      sends_enabled: true,
      station_id: "78958",
      total_correction_hpa: 0,
    },
  });
  render(<ERegister keepsTyped />);

  await waitFor(() => expect(mocks.settings).toHaveBeenCalled());
  await waitFor(() =>
    expect(screen.getByText("No saved observations yet")).toBeTruthy()
  );
  expect(screen.queryByTestId("sends-off-banner")).toBeNull();
  expect(screen.queryByTestId("sends-unknown-banner")).toBeNull();
});

/** The entry boxes of the form, by name; the calculated ones are read only. */
const entryBoxes = () =>
  (screen.getAllByRole("textbox") as HTMLInputElement[]).filter(
    (box) => !box.readOnly
  );

async function openNewObservation() {
  mocks.list.mockResolvedValue({ data: { observations: [] } });
  mocks.validate.mockResolvedValue({ data: { issues: [], valid: true } });
  render(<ERegister keepsTyped />);
  await screen.findByText("No saved observations yet");
  await userEvent.click(
    screen.getByRole("button", { name: "New observation" })
  );
}

it("starts with no measurement: a box nobody filled is empty, not a reading", async () => {
  await openNewObservation();
  const filled = entryBoxes()
    .filter((box) => box.value !== "")
    .map((box) => box.getAttribute("aria-label"));
  expect(filled).toEqual([
    "Report Indicator (MiMiMjMj)",
    "Date-Time GMT (YYGG)",
    "Wind Indicator (iw)",
    "Station Number (IIiii)",
    "Observer (Initial)",
  ]);
  await userEvent.click(
    screen.getByRole("button", { name: "Validate observation" })
  );
  const sent = mocks.validate.mock.calls[0]?.[0].body.workbook;
  expect(
    Object.keys(sent)
      .filter((key) => sent[key] !== "")
      .sort()
  ).toEqual([
    "day",
    "observer_initials",
    "report_type",
    "station_id",
    "time_utc",
    "wind_indicator",
  ]);
});

it.each([
  ["8", "012", "8012"],
  ["58", "012", "8012"],
  ["9", "004", "9004"],
])(
  "takes the 24-hour pressure change key by key: %s then %s",
  async (sign, change, stored) => {
    await openNewObservation();
    const signBox = screen.getByLabelText("Ind. & Sign (5j1)");
    await userEvent.type(signBox, sign);
    await userEvent.type(
      screen.getByLabelText("24-hour Barometric Change (P24P24P24)"),
      change
    );
    expect((signBox as HTMLInputElement).value).toBe(stored.slice(0, 1));
    await userEvent.click(
      screen.getByRole("button", { name: "Validate observation" })
    );
    expect(
      mocks.validate.mock.calls[0]?.[0].body.workbook.s3_baro_change_24h
    ).toBe(stored);
  }
);

it("shows fixed temperature prefixes without changing the entered digits", async () => {
  await openNewObservation();
  for (const [label, prefix] of [
    ["1Sn", "10"],
    ["2Sn", "20"],
  ] as const) {
    const signs = screen.getAllByLabelText(
      `Ind. & Sign (${label}), calculated`
    );
    expect(signs).toHaveLength(2);
    for (const sign of signs) {
      expect(sign).toHaveValue(prefix);
      expect(sign).toHaveAttribute("readonly");
    }
  }
  await userEvent.type(screen.getByLabelText("Air Temperature (TTT)"), "284");
  await userEvent.click(
    screen.getByRole("button", { name: "Validate observation" })
  );
  expect(mocks.validate.mock.calls[0]?.[0].body.workbook.air_temp).toBe("284");
});

it("sends the observation time with the check and drops the checked METAR when a value changes", async () => {
  mocks.list.mockResolvedValue({
    data: { observations: [] },
    error: undefined,
  });
  mocks.validate.mockResolvedValue({
    data: {
      valid: true,
      issues: [],
      expected_metar: "METAR TGPY 301200Z 07015KT 9999 NSC 28/21 Q1013=",
    },
  });
  render(<ERegister keepsTyped />);
  fireEvent.click(screen.getByRole("button", { name: "New observation" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Validate observation" })
  );

  await waitFor(() => expect(mocks.validate).toHaveBeenCalledTimes(1));
  const call = mocks.validate.mock.calls[0]?.[0];
  // Without observed_at the server skips the hour-to-hour history.
  expect(call.body.observed_at).toMatch(ISO_START);
  expect(call.body.workbook).toBeTruthy();
  expect(await screen.findByText("Checked")).toBeTruthy();

  fireEvent.change(screen.getByLabelText("Air Temperature (TTT)"), {
    target: { value: "5" },
  });
  expect(screen.queryByText("Checked")).toBeNull();
});

it("copies vertical visibility only from the checked METAR for the current readings", async () => {
  userEvent.setup();
  const writeText = vi.spyOn(navigator.clipboard, "writeText");
  const incompleteReport = "METAR TGPY 081200Z /////KT //// VV/// ///// Q////=";
  const checkedReport = "METAR TGPY 081200Z /////KT //// VV002 ///// Q////=";
  mocks.validate
    .mockResolvedValueOnce({
      data: { expected_metar: null, issues: [], valid: true },
    })
    .mockResolvedValueOnce({
      data: { expected_metar: incompleteReport, issues: [], valid: true },
    })
    .mockResolvedValueOnce({
      data: { expected_metar: checkedReport, issues: [], valid: true },
    });
  await openEntryForm();

  fireEvent.change(screen.getByLabelText("Total Cloud (N)"), {
    target: { value: "9" },
  });
  const [amount] = screen.getAllByLabelText("Amt of Layer (Ns)");
  fireEvent.change(amount as HTMLElement, { target: { value: "9" } });
  const height = screen.getByLabelText("Height of Lowest Layer (hshs)");
  fireEvent.change(height, { target: { value: "02" } });
  const copy = screen.getByRole("button", { name: "Copy" });
  expect(copy).toBeDisabled();

  clickButton("Validate observation");
  expect(await screen.findByText(TYPE_BY_HAND)).toBeVisible();
  expect(copy).toBeDisabled();

  clickButton("Validate observation");
  await screen.findByText("Checked");
  expect(copy).toBeDisabled();
  expect(writeText).not.toHaveBeenCalled();

  clickButton("Validate observation");
  await screen.findByText(codedReport(checkedReport));
  expect(copy).toBeEnabled();
  await act(async () => fireEvent.click(copy));
  expect(writeText).toHaveBeenCalledExactlyOnceWith(checkedReport);

  fireEvent.change(height, { target: { value: "03" } });
  expect(copy).toBeDisabled();
  writeText.mockRestore();
});

// Save and approve on the entry screen.
const SAVED = {
  body: {},
  created_at: "2026-11-08T12:01:00Z",
  id: "obs-1",
  kind: "SYNOP",
  observed_at: "2026-11-08T12:00:00Z",
  state: "draft",
  updated_at: "2026-11-08T12:01:00Z",
};
const ACCEPTED = { ...SAVED, state: "accepted" };

it("shows the restored observation and its own readings in the archive", async () => {
  const restored = { ...ACCEPTED, body: { time_mark_anemograph: "1215" } };
  const rejected = {
    ...SAVED,
    id: "rejected-correction",
    created_at: "2026-11-08T12:09:00Z",
    state: "rejected",
    body: { time_mark_anemograph: "1225" },
  };
  const superseded = {
    ...SAVED,
    id: "superseded-hour",
    observed_at: "2026-11-08T13:00:00Z",
    body: { time_mark_anemograph: "1335" },
    state: "superseded",
  };
  registerHolds(superseded, rejected, restored);
  render(<ERegister keepsTyped />);

  expect(await screen.findByText("1215")).toBeVisible();
  expect(screen.getByText("Last observation").parentElement).toHaveTextContent(
    "2026-11-08 12:00 UTC"
  );
  expect(screen.queryByText("1225")).toBeNull();
  expect(screen.queryByText("1335")).toBeNull();
});

it("keeps the archive empty when no observation counts", async () => {
  registerHolds({
    ...SAVED,
    state: "rejected",
    body: { time_mark_anemograph: "1225" },
  });
  render(<ERegister keepsTyped />);

  expect(await screen.findByText("No saved observations yet")).toBeVisible();
  expect(screen.queryByText("1225")).toBeNull();
});

const ORIGINAL = {
  ...ACCEPTED,
  body: { time_mark_anemograph: "1215" },
  coded: "AAXX restored",
  updated_at: "2026-11-08T12:09:00.000002Z",
};
const restoreResult = (original = ORIGINAL) => ({
  data: { observations: [original] },
});

async function rejectArchiveCorrection(
  readRestored: () => Promise<unknown> = () => Promise.resolve(restoreResult()),
  originalListed = true
) {
  const correction = {
    ...SAVED,
    id: "correction",
    created_at: "2026-11-08T12:09:00Z",
    supersedes_id: ORIGINAL.id,
    body: { time_mark_anemograph: "1225" },
  };
  const earlier = {
    ...ACCEPTED,
    id: "earlier-hour",
    observed_at: "2026-11-08T11:00:00Z",
    body: { time_mark_anemograph: "1115" },
  };
  mocks.list.mockImplementation(({ query }) => {
    let observations: object[] = [];
    if (query.kind === "SYNOP") {
      if (query.limit === 24) {
        observations = originalListed
          ? [correction, { ...ORIGINAL, state: "superseded" }, earlier]
          : [
              ...newerHours()
                .slice(0, 23)
                .map((item) => ({ ...item, state: "rejected" })),
              correction,
            ];
      } else if (query.observed_at) {
        return readRestored();
      } else if (
        query.state === "draft,qc_pending" &&
        !mocks.reject.mock.calls.length
      ) {
        observations = [correction];
      }
    }
    return Promise.resolve({ data: { observations } });
  });
  mocks.reject.mockResolvedValue({
    data: { ...correction, state: "rejected" },
  });
  render(<ERegister keepsTyped />);

  expect(await screen.findByText("1225")).toBeVisible();
  fireEvent.click(await screen.findByRole("button", { name: "Reject" }));
  fireEvent.change(screen.getByLabelText("Reason (required)"), {
    target: { value: "Wrong time mark" },
  });
  await act(async () => clickButton("Reject observation"));
}

it("shows the restored entry after rejecting a correction from the archive", async () => {
  await rejectArchiveCorrection();
  expect(await screen.findByText("1215")).toBeVisible();
  expect(screen.getByText(codedReport(ORIGINAL.coded))).toBeVisible();
});

it("shows the restored readings and SYNOP when the original was outside the archive page", async () => {
  await rejectArchiveCorrection(undefined, false);

  expect(screen.getByText("1215")).toBeVisible();
  expect(screen.getByText(codedReport(ORIGINAL.coded))).toBeVisible();
});

it.each([
  { workbook: { air_temp: "284" }, shown: "AAXX before" },
  { workbook: { air_temp: "286" }, shown: "Structured SYNOP record" },
])(
  "shows $shown after an acceptance that came back without its text",
  async ({ workbook, shown }) => {
    const draft = {
      ...SAVED,
      body: { workbook: { air_temp: "284" } },
      coded: "AAXX before",
    };
    mocks.list.mockImplementation(({ query }) =>
      Promise.resolve({
        data: { observations: query.kind === "SYNOP" ? [draft] : [] },
      })
    );
    mocks.accept.mockResolvedValue({
      data: { ...ACCEPTED, body: { workbook }, coded: null },
    });
    render(<ERegister keepsTyped />);

    fireEvent.click(await screen.findByRole("button", { name: "Accept" }));
    await act(async () => clickButton("Accept observation"));

    const synop = screen.getByRole("tabpanel", { name: "SYNOP" });
    expect(await within(synop).findByText("Accepted")).toBeVisible();
    expect(within(synop).getByText(codedReport(shown))).toBeVisible();
  }
);

it("asks for a reload when the restored observation could not be read", async () => {
  await rejectArchiveCorrection(() =>
    Promise.resolve({
      error: { detail: "Unavailable" },
      response: { status: 503 },
    })
  );

  expect(await screen.findByText("1115")).toBeVisible();
  expect(
    screen.getByText(
      "The observation list may be out of date, so reload the page."
    )
  ).toHaveAttribute("role", "alert");
});

it("ignores a restored observation older than the row already listed", async () => {
  const stale = { ...ORIGINAL, updated_at: "2026-11-08T12:09:00.000001Z" };
  await rejectArchiveCorrection(() => Promise.resolve(restoreResult(stale)));

  expect(await screen.findByText("1115")).toBeVisible();
  expect(screen.queryByText("1215")).toBeNull();
});

it("keeps a restored observation superseded if it was corrected again during the read", async () => {
  const delayed = Promise.withResolvers<ReturnType<typeof restoreResult>>();
  const read = vi
    .fn(() => Promise.resolve(restoreResult()))
    .mockReturnValueOnce(delayed.promise);
  const newCorrection = {
    ...SAVED,
    id: "new-correction",
    created_at: "2026-11-08T12:10:00Z",
    supersedes_id: ORIGINAL.id,
    coded: "AAXX new correction",
  };
  checked([]);
  mocks.correct.mockResolvedValue({ data: newCorrection });

  await rejectArchiveCorrection(read);
  expect(await screen.findByText("1115")).toBeVisible();
  expect(read).toHaveBeenCalledTimes(1);
  clickButton("New observation");
  editAirTemperature();
  clickButton("Save draft");
  fireEvent.click(await screen.findByRole("button", { name: REPLACE }));
  await screen.findByText(DRAFT_SAVED);
  clickButton("Observation archive");

  await act(async () => delayed.resolve(restoreResult()));

  expect(screen.getByText(codedReport(newCorrection.coded))).toBeVisible();
  clickButton("View all (4)");
  const history = screen.getByRole("table", { name: "SYNOP history" });
  const originalRow = within(history)
    .getByText(codedReport(ORIGINAL.coded))
    .closest("tr");
  expect(originalRow).toHaveTextContent("Superseded");
});

it("keeps a superseded entry's approval details and COR note when a correction holds the hour", async () => {
  const draft = { ...SAVED, coded: "AAXX original draft" };
  const accepted = {
    ...draft,
    coded: "AAXX approved original",
    qc_at: "2026-11-08T12:04:00Z",
    state: "accepted",
    updated_at: "2026-11-08T12:04:00Z",
  };
  const correction = {
    ...draft,
    id: "new-correction",
    created_at: "2026-11-08T12:05:00Z",
    updated_at: "2026-11-08T12:05:00Z",
    supersedes_id: draft.id,
    coded: "AAXX new correction",
  };
  const delayed = Promise.withResolvers<{ data: typeof accepted }>();
  let holder = draft;
  mocks.list.mockImplementation(({ query }) =>
    Promise.resolve({
      data: {
        observations:
          query.kind === "SYNOP" && query.state !== "accepted" ? [holder] : [],
      },
    })
  );
  mocks.accept.mockReturnValue(delayed.promise);
  mocks.correct.mockImplementation(() => {
    holder = correction;
    return Promise.resolve({ data: correction });
  });
  checked([]);
  render(<ERegister keepsTyped />);

  fireEvent.click(await screen.findByRole("button", { name: "Accept" }));
  clickButton("Accept observation");
  expect(mocks.accept).toHaveBeenCalledTimes(1);
  clickButton("Cancel");
  clickButton("New observation");
  editAirTemperature();
  clickButton("Save draft");
  fireEvent.click(await screen.findByRole("button", { name: REPLACE }));
  await screen.findByText(DRAFT_SAVED);

  mocks.list.mockClear();
  await act(async () => delayed.resolve({ data: accepted }));

  expect(screen.getByText(ADD_BY_HAND)).toBeVisible();
  clickButton("Observation archive");
  expect(mocks.list).toHaveBeenCalledWith(
    expect.objectContaining({
      query: expect.objectContaining({ observed_at: draft.observed_at }),
    })
  );
  const synop = screen.getByRole("tabpanel", { name: "SYNOP" });
  expect(within(synop).getByText(codedReport(correction.coded))).toBeVisible();
  clickButton("View all (2)");
  const history = screen.getByRole("table", { name: "SYNOP history" });
  expect(
    within(history).getByText(codedReport(accepted.coded)).closest("tr")
  ).toHaveTextContent("Superseded");
});

it("keeps a late rejection on its row when another draft holds the hour", async () => {
  const draft = { ...SAVED, coded: "AAXX original draft" };
  const rejected = {
    ...draft,
    state: "rejected",
    updated_at: "2026-11-08T12:04:00Z",
  };
  const holder = {
    ...SAVED,
    id: "new-draft",
    coded: "AAXX current draft",
    created_at: "2026-11-08T12:05:00Z",
  };
  const delayed = Promise.withResolvers<{ data: typeof rejected }>();
  let held = draft;
  mocks.list.mockImplementation(({ query }) =>
    Promise.resolve({
      data: { observations: query.kind === "SYNOP" ? [held] : [] },
    })
  );
  mocks.reject.mockReturnValue(delayed.promise);
  checked([]);
  render(<ERegister keepsTyped />);

  fireEvent.click(await screen.findByRole("button", { name: "Reject" }));
  fireEvent.change(screen.getByLabelText("Reason (required)"), {
    target: { value: "Wrong hour" },
  });
  clickButton("Reject observation");
  expect(mocks.reject).toHaveBeenCalledTimes(1);
  clickButton("Cancel");
  held = holder;
  clickButton("New observation");
  editAirTemperature();
  clickButton("Save draft");
  await screen.findByRole("button", { name: REPLACE });
  clickButton("Go back");
  clickButton("Observation archive");

  mocks.list.mockClear();
  await act(async () => delayed.resolve({ data: rejected }));

  expect(mocks.list).toHaveBeenCalledWith(
    expect.objectContaining({
      query: expect.objectContaining({ observed_at: draft.observed_at }),
    })
  );
  const synop = screen.getByRole("tabpanel", { name: "SYNOP" });
  expect(within(synop).getByText(codedReport(holder.coded))).toBeVisible();
  clickButton("View all (2)");
  const history = screen.getByRole("table", { name: "SYNOP history" });
  expect(
    within(history).getByText(codedReport(draft.coded)).closest("tr")
  ).toHaveTextContent("Rejected");
});

it("shows a draft as rejected when the reply arrives after the hour was read again", async () => {
  const draft = { ...SAVED, coded: "AAXX original draft" };
  const rejected = {
    ...draft,
    state: "rejected",
    updated_at: "2026-11-08T12:04:00Z",
  };
  const delayed = Promise.withResolvers<{ data: typeof rejected }>();
  let held = [draft];
  mocks.list.mockImplementation(({ query }) =>
    Promise.resolve({
      data: {
        observations:
          query.kind === "SYNOP" && query.state !== "accepted" ? held : [],
      },
    })
  );
  mocks.reject.mockReturnValue(delayed.promise);
  checked([]);
  render(<ERegister keepsTyped />);

  fireEvent.click(await screen.findByRole("button", { name: "Reject" }));
  const [reason] = screen.getAllByRole("textbox");
  fireEvent.change(reason as HTMLElement, { target: { value: "Wrong hour" } });
  clickButton("Reject observation");
  expect(mocks.reject).toHaveBeenCalledTimes(1);
  clickButton("Cancel");
  clickButton("New observation");
  editAirTemperature();
  clickButton("Save draft");
  await screen.findByRole("button", { name: REPLACE });
  clickButton("Go back");
  clickButton("Observation archive");

  held = [];
  await act(async () => delayed.resolve({ data: rejected }));

  expect(screen.getByText("No current SYNOP report.")).toBeVisible();
  clickButton("View all (1)");
  const history = screen.getByRole("table", { name: "SYNOP history" });
  expect(
    within(history).getByText(codedReport(draft.coded)).closest("tr")
  ).toHaveTextContent("Rejected");
});

it("shows generated SYNOP text and only the raw text for aviation reports", async () => {
  const generated = "AAXX generated SYNOP";
  const raw = "AAXX raw SYNOP";
  const metar = "METAR raw aviation";
  const aviationFallback = "AAXX wrong for aviation";
  const observations = {
    SYNOP: [
      { ...SAVED, raw_tac: "", coded: generated },
      {
        ...SAVED,
        id: "earlier-synop",
        observed_at: "2026-11-08T11:00:00Z",
        raw_tac: raw,
        coded: "AAXX unused",
      },
    ],
    METAR: [
      { ...SAVED, kind: "METAR", raw_tac: metar, coded: aviationFallback },
    ],
    SPECI: [
      { ...SAVED, kind: "SPECI", raw_tac: null, coded: aviationFallback },
    ],
  };
  mocks.list.mockImplementation(({ query }) =>
    Promise.resolve({
      data: {
        observations:
          observations[query.kind as keyof typeof observations] ?? [],
      },
    })
  );
  render(<ERegister keepsTyped />);

  expect(await screen.findByText(codedReport(generated))).toBeVisible();
  clickButton("View all (2)");
  // The acceptance queue shows the generated text of the same entry, so look here only.
  const history = within(screen.getByRole("table", { name: "SYNOP history" }));
  expect(history.getByText(codedReport(raw))).toBeVisible();
  expect(history.queryByText(codedReport("AAXX unused"))).toBeNull();
  fireEvent.click(screen.getByRole("tab", { name: "METAR" }));
  expect(await screen.findByText(codedReport(metar))).toBeVisible();
  fireEvent.click(screen.getByRole("tab", { name: "SPECI" }));
  expect(
    await screen.findByText(codedReport("Structured SPECI record"))
  ).toBeVisible();
  expect(screen.queryByText(codedReport(aviationFallback))).toBeNull();
});

const DRAFT_LABEL = "Draft · QC required";
const APPROVED_LABEL = "Approved";
const APPROVED_TEXT = /Approved\. Queued for WIS2/u;
const ONE_NOTE = /1 note/u;
const FIX_ERRORS = /Not approved: fix the errors/u;
const NO_APPROVAL_ACCESS = /Saved as a draft, but you do not have access/u;
const SEND_FAILED =
  /Approved, but a send was not queued: WIS2 is not configured/u;
const CHECKS_FAILED = /the checks could not run/u;
const NOT_SAVED = /the observation was not saved/u;
const UNCONFIRMED = /Could not confirm whether it was approved/u;
const CHECK_SAVED_HOUR =
  /Could not confirm.*Check the saved hour before pressing again/u;
const NOT_APPROVED = /Not approved/u;
const SAVED_AS_DRAFT = /Not approved\. It is saved as a draft/u;

/** As many hours as the page reads, all after the hour of the form. */
function newerHours() {
  const nextHour = Date.parse(ACCEPTED.observed_at) + 3_600_000;
  return Array.from({ length: 24 }, (_, index) => ({
    ...ACCEPTED,
    id: `newer-${index}`,
    observed_at: new Date(nextHour + index * 3_600_000).toISOString(),
  })).reverse();
}

async function openEntryForm(held: object[] = []) {
  mocks.list.mockResolvedValue({ data: { observations: held } });
  render(<ERegister keepsTyped />);
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "New observation" })).toBeTruthy()
  );
  fireEvent.click(screen.getByRole("button", { name: "New observation" }));
}

/** What the register answers from now on when it is asked who holds the hour. */
function registerHolds(...observations: object[]) {
  mocks.list.mockResolvedValue({ data: { observations } });
}

/** The register holds `entry` with the values that this form saved last. */
function registerHoldsAsSaved(entry: object) {
  const saved = mocks.create.mock.calls.at(-1)?.[0].body.body;
  registerHolds({ ...entry, body: saved });
}

/** An accept call without an answer, after which the register holds `entry`. */
function unclearAccept(entry: object) {
  mocks.accept.mockImplementation(() => {
    registerHolds(entry);
    return Promise.reject(new Error("network"));
  });
}

const checkedValues = () =>
  mocks.validate.mock.calls.at(-1)?.[0].body.workbook ?? {};

function checked(issues: object[], valid = true) {
  mocks.validate.mockResolvedValue({ data: { issues, valid } });
}

function approve() {
  fireEvent.click(screen.getByRole("button", { name: "Save and approve" }));
}

it("saves and approves in one step when there are no notes", async () => {
  checked([]);
  mocks.create.mockResolvedValue({ data: SAVED });
  mocks.accept.mockResolvedValue({ data: ACCEPTED });
  await openEntryForm();

  approve();

  await waitFor(() => expect(screen.getByText(APPROVED_TEXT)).toBeTruthy());
  expect(mocks.create).toHaveBeenCalledTimes(1);
  expect(mocks.accept).toHaveBeenCalledWith(
    expect.objectContaining({
      body: { reason: null, updated_at: SAVED.updated_at },
      path: { observation_id: "obs-1" },
    })
  );
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

it("labels the hour approved after approval, and a draft again after an edit", async () => {
  checked([]);
  mocks.create.mockResolvedValue({ data: SAVED });
  mocks.accept.mockResolvedValue({ data: ACCEPTED });
  await openEntryForm();
  expect(screen.getByText(DRAFT_LABEL)).toBeTruthy();

  approve();

  await screen.findByText(APPROVED_LABEL);
  expect(screen.queryByText(DRAFT_LABEL)).toBeNull();

  editAirTemperature();

  expect(screen.getByText(DRAFT_LABEL)).toBeTruthy();
  expect(screen.queryByText(APPROVED_LABEL)).toBeNull();
});

it("no longer labels the hour approved when new station amounts change its pressures", async () => {
  const amounts = {
    qfe_offset_hpa: 0.3,
    qnh_offset_hpa: 0.1,
    sea_level_offset_hpa: 1,
    station_id: "78958",
    total_correction_hpa: 0,
  };
  mocks.settings.mockResolvedValue({ data: amounts });
  mocks.putSettings.mockResolvedValue({
    data: { ...amounts, qfe_offset_hpa: 0.4 },
  });
  checked([]);
  mocks.create.mockResolvedValue({ data: SAVED });
  mocks.accept.mockResolvedValue({ data: ACCEPTED });
  await openEntryForm();
  const qfe = () => screen.getByLabelText<HTMLInputElement>("QFE amount (hPa)");
  await waitFor(() => expect(qfe().value).toBe("0.3"));
  approve();
  await screen.findByText(APPROVED_LABEL);

  fireEvent.change(qfe(), { target: { value: "0.4" } });
  fireEvent.click(screen.getByRole("button", { name: "Save settings" }));

  await screen.findByText(DRAFT_LABEL);
  expect(screen.queryByText(APPROVED_LABEL)).toBeNull();
});

it("says so when approved but a send could not be queued", async () => {
  checked([]);
  mocks.create.mockResolvedValue({ data: SAVED });
  mocks.accept.mockResolvedValue({ data: ACCEPTED });
  mocks.sends.mockResolvedValue({
    data: {
      sends: [
        {
          ...QUEUED,
          last_error: "WIS2 is not configured",
          status: "failed",
        },
      ],
    },
  });
  await openEntryForm();

  approve();

  await waitFor(() => expect(screen.getByText(SEND_FAILED)).toBeTruthy());
});

const SENDING_REQUIREMENT = "WIS2 and email require station sending to be on.";

it("asks the observer to confirm when the checks have notes, and waits", async () => {
  checked([
    {
      code: "gust_below_mean",
      field: "wind_gust",
      message: "Gust below the mean wind",
      severity: "warning",
    },
  ]);
  mocks.create.mockResolvedValue({ data: SAVED });
  mocks.accept.mockResolvedValue({ data: ACCEPTED });
  await openEntryForm();

  approve();

  const dialog = await screen.findByRole("alertdialog");
  expect(dialog.textContent).toMatch(ONE_NOTE);
  expect(dialog.textContent).toContain(SENDING_REQUIREMENT);
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.accept).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Approve anyway" }));
  await waitFor(() => expect(screen.getByText(APPROVED_TEXT)).toBeTruthy());
  expect(mocks.accept).toHaveBeenCalledTimes(1);
});

it.each([false, true])(
  "shows notes first returned by the approval recheck (initial notes: %s)",
  async (initialNotes) => {
    const initialMessage = "Read the original gust note";
    const note = {
      code: "gust",
      field: "wind_gust",
      message: "Read the new gust note",
      severity: "warning",
    };
    checked([note]);
    mocks.validate.mockResolvedValueOnce({
      data: {
        valid: true,
        issues: initialNotes ? [{ ...note, message: initialMessage }] : [],
      },
    });
    mocks.create.mockResolvedValue({ data: SAVED });
    mocks.accept.mockResolvedValue({ data: ACCEPTED });
    await openEntryForm();

    approve();
    if (initialNotes) {
      await screen.findByText(initialMessage, { exact: false });
      clickButton("Approve anyway");
    }

    await screen.findByText(note.message, { exact: false });
    expect(
      screen.queryByRole("alertdialog", { name: "Confirm approval" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Approve anyway" })
    ).toBeEnabled();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.accept).not.toHaveBeenCalled();

    clickButton("Approve anyway");
    await screen.findByText(APPROVED_TEXT);
    expect(mocks.accept).toHaveBeenCalledTimes(1);
  }
);

it("going back from the confirmation approves nothing", async () => {
  checked([
    { code: "c", field: "wind_gust", message: "A note", severity: "warning" },
  ]);
  await openEntryForm();

  approve();
  await screen.findByRole("alertdialog");
  fireEvent.click(screen.getByRole("button", { name: "Go back" }));

  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.accept).not.toHaveBeenCalled();
});

it("closes the confirmation when the values change, so the notes seen are the notes approved", async () => {
  checked([
    { code: "c", field: "wind_gust", message: "A note", severity: "warning" },
  ]);
  await openEntryForm();

  approve();
  await screen.findByRole("alertdialog");
  const firstInput = screen.getAllByRole("textbox").at(0);
  expect(firstInput).toBeTruthy();
  if (firstInput) fireEvent.change(firstInput, { target: { value: "99" } });

  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(mocks.accept).not.toHaveBeenCalled();
});

it("closes the confirmation at a new check, whose notes can be others", async () => {
  checked([
    { code: "c", field: "wind_gust", message: "A note", severity: "warning" },
  ]);
  await openEntryForm();

  approve();
  await screen.findByRole("alertdialog");
  clickButton("Validate observation");

  expect(screen.queryByRole("alertdialog")).toBeNull();
  await waitFor(() => expect(mocks.validate).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.accept).not.toHaveBeenCalled();
});

it("does not save or approve while the checks have errors", async () => {
  checked(
    [{ code: "c", field: "wind_dir", message: "Bad", severity: "error" }],
    false
  );
  await openEntryForm();

  approve();

  await waitFor(() => expect(screen.getByText(FIX_ERRORS)).toBeTruthy());
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.accept).not.toHaveBeenCalled();
});

it("says so when the draft is saved but the person may not approve", async () => {
  checked([]);
  mocks.create.mockResolvedValue({ data: SAVED });
  mocks.accept.mockResolvedValue({
    error: { detail: "forbidden" },
    response: { status: 403 },
  });
  await openEntryForm();

  approve();

  await waitFor(() =>
    expect(screen.getByText(NO_APPROVAL_ACCESS)).toBeTruthy()
  );
});

it("a second click in the same moment makes one approval", async () => {
  checked([]);
  mocks.create.mockResolvedValue({ data: SAVED });
  mocks.accept.mockResolvedValue({ data: ACCEPTED });
  await openEntryForm();

  const button = screen.getByRole("button", { name: "Save and approve" });
  act(() => {
    button.click();
    button.click();
  });

  await waitFor(() => expect(screen.getByText(APPROVED_TEXT)).toBeTruthy());
  expect(mocks.accept).toHaveBeenCalledTimes(1);
  expect(mocks.create).toHaveBeenCalledTimes(1);
});

it("treats an unclear accept as approved when the register says so, and never saves a correction on retry", async () => {
  checked([]);
  mocks.create.mockResolvedValue({ data: SAVED });
  unclearAccept(ACCEPTED);
  await openEntryForm();

  approve();

  await waitFor(() => expect(screen.getByText(APPROVED_TEXT)).toBeTruthy());
  registerHoldsAsSaved(ACCEPTED);
  approve();
  await waitFor(() => expect(mocks.sends).toHaveBeenCalledTimes(2));
  expect(mocks.create).toHaveBeenCalledTimes(1);
  expect(mocks.correct).not.toHaveBeenCalled();
  expect(mocks.accept).toHaveBeenCalledTimes(1);
});

it("never leaves the form stuck on Approving when a call throws", async () => {
  checked([]);
  mocks.create.mockResolvedValue({ data: SAVED });
  unclearAccept(SAVED);
  await openEntryForm();

  approve();

  await waitFor(() => expect(screen.getByText(SAVED_AS_DRAFT)).toBeTruthy());
  expect(
    (
      screen.getByRole("button", {
        name: "Save and approve",
      }) as HTMLButtonElement
    ).disabled
  ).toBe(false);
});

function isEnabled(name: string): boolean {
  return !(screen.getByRole("button", { name }) as HTMLButtonElement).disabled;
}

it("leaves the form usable when the checks throw", async () => {
  mocks.validate.mockRejectedValue(new Error("network"));
  await openEntryForm();

  approve();

  await waitFor(() => expect(screen.getByText(CHECKS_FAILED)).toBeTruthy());
  expect(isEnabled("Save and approve")).toBe(true);
  expect(isEnabled("Validate observation")).toBe(true);
});

it("leaves the form usable when saving throws", async () => {
  checked([]);
  mocks.create.mockRejectedValue(new Error("network"));
  await openEntryForm();

  approve();

  await waitFor(() => expect(screen.getByText(NOT_SAVED)).toBeTruthy());
  expect(mocks.accept).not.toHaveBeenCalled();
  expect(isEnabled("Save and approve")).toBe(true);
  expect(isEnabled("Save draft")).toBe(true);
});

it("after an unconfirmed approval the next try checks before saving anything", async () => {
  checked([]);
  mocks.create.mockResolvedValue({ data: SAVED });
  mocks.accept.mockRejectedValue(new Error("network"));
  await openEntryForm();

  approve();
  await waitFor(() => expect(screen.getByText(UNCONFIRMED)).toBeTruthy());

  mocks.list.mockResolvedValue({ data: { observations: [ACCEPTED] } });
  approve();

  await waitFor(() => expect(screen.getByText(APPROVED_TEXT)).toBeTruthy());
  expect(mocks.create).toHaveBeenCalledTimes(1);
  expect(mocks.correct).not.toHaveBeenCalled();
  expect(mocks.accept).toHaveBeenCalledTimes(1);
});

it("saving the draft again after approving does not touch the approved observation", async () => {
  checked([]);
  mocks.create.mockResolvedValue({ data: SAVED });
  mocks.accept.mockResolvedValue({ data: ACCEPTED });
  await openEntryForm();

  approve();
  await waitFor(() => expect(screen.getByText(APPROVED_TEXT)).toBeTruthy());
  registerHoldsAsSaved(ACCEPTED);
  const looks = mocks.list.mock.calls.length;
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));

  // The form looked at the register again, and the save has ended.
  await waitFor(() => {
    expect(mocks.list.mock.calls.length).toBeGreaterThan(looks);
    expect(isEnabled("Save draft")).toBe(true);
  });
  expect(screen.getByText(APPROVED_TEXT)).toBeTruthy();
  expect(mocks.create).toHaveBeenCalledTimes(1);
  expect(mocks.correct).not.toHaveBeenCalled();
});

const CONFLICT = { error: { detail: "exists" }, response: { status: 409 } };
const CORRECTION = {
  ...SAVED,
  id: "obs-2",
  updated_at: "2026-11-08T12:04:00Z",
};
const REPLACE = "Replace it with my values";
const DRAFT_SAVED = /Draft saved\./u;
const SUGGESTED_METAR = /^METAR (?:COR )?TGPY 081200Z .*=$/u;
const ALREADY_APPROVED = /already approved with these values/u;
const TYPE_BY_HAND = /type the report by hand/iu;
const ADD_BY_HAND = /add COR after METAR/u;
const OTHERS_APPROVED =
  "Your values are not approved: a colleague or another tab changed the entry after you saved it, and those values were approved. Look at the observation list, then try again.";
const CHANGED_ENTRY =
  "Not approved: the entry was changed after you saved it. Look at the observation list, then try again.";

function clickButton(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}

async function openHeldHour(holder: object) {
  checked([]);
  mocks.create.mockResolvedValue(CONFLICT);
  mocks.correct.mockResolvedValue({ data: CORRECTION });
  await openEntryForm([holder]);
}

it("says where an hour that is an archive record is corrected", async () => {
  checked([]);
  mocks.create.mockResolvedValue(CONFLICT);
  await openEntryForm([]);
  mocks.list.mockImplementation(({ query }) =>
    Promise.resolve({
      data: {
        observations:
          query.state === "historical"
            ? [{ ...SAVED, state: "historical" }]
            : [],
      },
    })
  );
  editAirTemperature();
  clickButton("Save draft");
  const link = await screen.findByRole("link", { name: "Old observations" });
  expect(link.getAttribute("href")).toBe("/wxproducts/hourly/old");
  expect(mocks.correct).not.toHaveBeenCalled();
});

it("asks before replacing another observer's draft and keeps the entries on Go back", async () => {
  await openHeldHour({ ...SAVED, actor_name: "Duty observer" });
  editAirTemperature();
  clickButton("Save draft");

  const question = await screen.findByRole("alertdialog");
  expect(question.textContent).toContain("a draft");
  expect(question.textContent).toContain("Duty observer");
  expect(question.textContent).toContain("12:00 UTC");
  expect(question.textContent).toContain(
    "Your values replace it as a correction. The earlier entry stays listed, struck out. The hour counts again once your correction is approved."
  );
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Go back" })
    )
  );
  expect(mocks.correct).not.toHaveBeenCalled();
  clickButton("Go back");
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.getByLabelText("Air Temperature (TTT)")).toHaveProperty(
    "value",
    "5"
  );
  expect(mocks.correct).not.toHaveBeenCalled();
  expect(mocks.accept).not.toHaveBeenCalled();
});

it("saves one correction as a draft only after confirmation", async () => {
  await openHeldHour({ ...SAVED, actor_name: null, state: "qc_pending" });
  clickButton("Save draft");
  const question = await screen.findByRole("alertdialog");
  expect(question.textContent).toContain("another observer");
  expect(question.textContent).toContain("waiting for a check");
  expect(mocks.correct).not.toHaveBeenCalled();
  clickButton(REPLACE);
  const saved = await screen.findByText(DRAFT_SAVED);
  expect(saved.textContent).toContain(SENDING_REQUIREMENT);
  expect(mocks.correct).toHaveBeenCalledTimes(1);
  expect(mocks.correct.mock.calls[0]?.[0]).toMatchObject({
    path: { observation_id: SAVED.id },
    body: { body: checkedValues() },
    query: { updated_at: SAVED.updated_at },
  });
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.accept).not.toHaveBeenCalled();
});

it("approves the correction only after confirming the approved entry it replaces", async () => {
  await openHeldHour(ACCEPTED);
  mocks.accept.mockResolvedValue({
    data: { ...CORRECTION, state: "accepted" },
  });

  approve();
  const question = await screen.findByRole("alertdialog");
  expect(question.textContent).toContain("is approved.");
  expect(screen.queryByText(NOT_SAVED)).toBeNull();
  expect(mocks.correct).not.toHaveBeenCalled();
  expect(mocks.accept).not.toHaveBeenCalled();
  clickButton(REPLACE);
  await waitFor(() => expect(screen.getByText(APPROVED_TEXT)).toBeTruthy());
  expect(mocks.correct).toHaveBeenCalledTimes(1);
  expect(mocks.accept).toHaveBeenCalledWith(
    expect.objectContaining({
      body: { reason: null, updated_at: CORRECTION.updated_at },
      path: { observation_id: CORRECTION.id },
    })
  );
});

it("asks again when a different entry holds the hour at confirmation", async () => {
  await openHeldHour(ACCEPTED);
  clickButton("Save draft");
  await screen.findByRole("alertdialog");
  const next = { ...SAVED, id: "obs-3", actor_name: "Next observer" };
  mocks.list.mockResolvedValue({ data: { observations: [next] } });
  clickButton(REPLACE);
  await waitFor(() =>
    expect(screen.getByRole("alertdialog").textContent).toContain(
      "Next observer"
    )
  );
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Go back" })
    )
  );
  expect(mocks.correct).not.toHaveBeenCalled();
  clickButton(REPLACE);
  await screen.findByText(DRAFT_SAVED);
  expect(mocks.correct).toHaveBeenCalledTimes(1);
  expect(mocks.correct.mock.calls[0]?.[0].path.observation_id).toBe(next.id);
});

it("asks again if a correction takes the hour after the last lookup", async () => {
  await openHeldHour(ACCEPTED);
  clickButton("Save draft");
  await screen.findByRole("alertdialog");
  mocks.correct.mockImplementationOnce(() => {
    const next = { ...CORRECTION, actor_name: "Next observer" };
    mocks.list.mockResolvedValue({ data: { observations: [next] } });
    return Promise.resolve(CONFLICT);
  });
  clickButton(REPLACE);
  await waitFor(() =>
    expect(screen.getByRole("alertdialog").textContent).toContain(
      "Next observer"
    )
  );
  expect(mocks.correct).toHaveBeenCalledTimes(1);
  expect(mocks.accept).not.toHaveBeenCalled();
});

it("asks again when the entry was saved again after the question", async () => {
  await openHeldHour({ ...SAVED, actor_name: "Duty observer" });
  clickButton("Save draft");
  await screen.findByRole("alertdialog");
  const edited = { ...SAVED, updated_at: "2026-11-08T12:09:00Z" };
  mocks.correct.mockImplementationOnce(() => {
    registerHolds(edited);
    return Promise.resolve(CONFLICT);
  });
  clickButton(REPLACE);
  await waitFor(() => expect(mocks.correct).toHaveBeenCalledTimes(1));
  await screen.findByRole("alertdialog");
  expect(screen.queryByText(DRAFT_SAVED)).toBeNull();
  // The next yes counts for the version that is shown now.
  clickButton(REPLACE);
  await screen.findByText(DRAFT_SAVED);
  expect(
    mocks.correct.mock.calls.map(([call]) => call.query.updated_at)
  ).toEqual([SAVED.updated_at, edited.updated_at]);
});

it("asks the register before it says that the hour is already approved", async () => {
  checked([]);
  mocks.create.mockResolvedValue({ data: SAVED });
  mocks.accept.mockResolvedValue({ data: ACCEPTED });
  mocks.correct.mockResolvedValue({ data: CORRECTION });
  await openEntryForm();
  approve();
  await screen.findByText(APPROVED_TEXT);
  // Another observer replaced it, and the replacement was approved.
  const other = {
    ...ACCEPTED,
    actor_name: "Next observer",
    body: { air_temp: "301" },
    id: "obs-9",
    updated_at: "2026-11-08T12:20:00Z",
  };
  registerHolds(other);
  clickButton("Save draft");
  const question = await screen.findByRole("alertdialog");
  expect(question.textContent).toContain("Next observer");
  expect(screen.queryByText(ALREADY_APPROVED)).toBeNull();
  expect(isEnabled("Email observation")).toBe(false);
  clickButton(REPLACE);
  await screen.findByText(DRAFT_SAVED);
  expect(mocks.correct.mock.calls[0]?.[0]).toMatchObject({
    path: { observation_id: other.id },
    query: { updated_at: other.updated_at },
  });
  expect(isEnabled("Email observation")).toBe(false);
});

it("closes the replacement question on Escape or an edit", async () => {
  await openHeldHour(ACCEPTED);
  approve();
  await screen.findByRole("alertdialog");
  // The question takes the focus once it listens to the keyboard.
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Go back" })
    )
  );
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("alertdialog")).toBeNull();
  approve();
  await screen.findByRole("alertdialog");
  editAirTemperature();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(mocks.correct).not.toHaveBeenCalled();
  expect(mocks.accept).not.toHaveBeenCalled();
});

// The list of the start does not show these values; the look at who holds the hour does.
async function openApprovedWithTheSameValues() {
  await openHeldHour(ACCEPTED);
  mocks.list.mockImplementation(() =>
    Promise.resolve({
      data: { observations: [{ ...ACCEPTED, body: checkedValues() }] },
    })
  );
}

it("changes nothing and does not ask when the approved entry already has these values", async () => {
  await openApprovedWithTheSameValues();
  clickButton("Save draft");
  await screen.findByText(ALREADY_APPROVED);
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.queryByText(DRAFT_SAVED)).toBeNull();
  expect(mocks.correct).not.toHaveBeenCalled();
  editAirTemperature();
  expect(screen.queryByText(ALREADY_APPROVED)).toBeNull();
});

it("says approved without approving again when the approved entry already has these values", async () => {
  await openApprovedWithTheSameValues();
  approve();
  await screen.findByText(APPROVED_TEXT);
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(mocks.correct).not.toHaveBeenCalled();
  expect(mocks.accept).not.toHaveBeenCalled();
});

it("stops a hand send when saving needs a replacement decision", async () => {
  await openHeldHour(ACCEPTED);
  clickButton("Send last obs");
  clickButton("Confirm");
  await screen.findByRole("alertdialog");
  expect(isEnabled("Send last obs")).toBe(false);
  expect(isEnabled("Email observation")).toBe(false);
  expect(mocks.correct).not.toHaveBeenCalled();
  clickButton(REPLACE);
  await screen.findByText(DRAFT_SAVED);
  expect(mocks.publish).not.toHaveBeenCalled();
  expect(mocks.email).not.toHaveBeenCalled();
});

it("asks before it replaces an hour that was approved in this visit", async () => {
  checked([]);
  await openEntryForm();
  mocks.create.mockResolvedValueOnce({ data: SAVED });
  mocks.accept.mockImplementation(() => {
    registerHolds(ACCEPTED);
    return Promise.resolve({ data: ACCEPTED });
  });
  approve();
  await screen.findByText(APPROVED_TEXT);
  // The page stays open, and the next readings are keyed over the approved ones.
  editAirTemperature();
  approve();
  const question = await screen.findByRole("alertdialog");
  expect(question.textContent).toContain("12:00 UTC");
  expect(question.textContent).toContain("is approved.");
  expect(mocks.correct).not.toHaveBeenCalled();
  expect(mocks.accept).toHaveBeenCalledTimes(1);
});

it("corrects a draft of this form that was already sent without asking", async () => {
  checked([]);
  await openEntryForm();
  mocks.correct.mockResolvedValue({ data: CORRECTION });
  // The register updates an unsent draft in place and refuses a sent one.
  mocks.create.mockResolvedValue(CONFLICT).mockResolvedValueOnce({
    data: SAVED,
  });
  mocks.accept.mockResolvedValue({
    data: { ...CORRECTION, state: "accepted" },
  });
  clickButton("Save draft");
  await screen.findByText(DRAFT_SAVED);
  registerHolds(SAVED);
  editAirTemperature();
  approve();
  await screen.findByText(APPROVED_TEXT);
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(mocks.correct).toHaveBeenCalledTimes(1);
  expect(mocks.accept.mock.calls[0]?.[0].path.observation_id).toBe(
    CORRECTION.id
  );
});

it("says approved when another person approved exactly these values first", async () => {
  checked([]);
  mocks.create.mockResolvedValue({ data: SAVED });
  mocks.accept.mockImplementation(() => {
    registerHolds({ ...ACCEPTED, body: checkedValues() });
    return Promise.resolve(CONFLICT);
  });
  await openEntryForm();
  approve();
  await screen.findByText(APPROVED_TEXT);
  expect(mocks.correct).not.toHaveBeenCalled();
});

it("does not say approved when the entry was approved with other values", async () => {
  checked([]);
  mocks.create.mockResolvedValue({ data: SAVED });
  mocks.accept.mockImplementation(() => {
    registerHolds({
      ...ACCEPTED,
      body: { ...checkedValues(), air_temp: "0290" },
    });
    return Promise.resolve(CONFLICT);
  });
  await openEntryForm();
  editAirTemperature();
  approve();
  await screen.findByText(OTHERS_APPROVED);
  expect(screen.queryByText(APPROVED_TEXT)).toBeNull();

  // The register no longer holds these readings, so the archive keeps them.
  clickButton("Observation archive");
  expect(screen.queryByRole("button", { name: "New observation" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: CONTINUE_ENTRY }));
  expect(screen.getByLabelText("Air Temperature (TTT)")).toHaveProperty(
    "value",
    "5"
  );
});

it.each([
  ["rejected", "Not approved. The register shows it as rejected."],
  // It can have been approved before a correction took its place.
  [
    "superseded",
    "Another entry replaced yours after you saved it. Look at the observation list, then try again.",
  ],
])(
  "keeps the readings when the register shows the saved entry as %s",
  async (state, message) => {
    checked([]);
    mocks.create.mockResolvedValue({ data: SAVED });
    unclearAccept({ ...SAVED, state });
    await openEntryForm();
    editAirTemperature();
    approve();
    await screen.findByText(message);
    clickButton("Observation archive");
    expect(screen.getByRole("button", { name: CONTINUE_ENTRY })).toBeTruthy();
  }
);

it("reports a changed entry on accept without leaving an approval pending", async () => {
  checked([]);
  mocks.create.mockResolvedValue({ data: SAVED });
  mocks.accept.mockResolvedValue(CONFLICT);
  await openEntryForm();
  const reads = mocks.list.mock.calls.length;
  approve();
  await screen.findByText(CHANGED_ENTRY);
  registerHoldsAsSaved({ ...SAVED, actor_id: "user-me" });
  mocks.accept.mockResolvedValue({ data: ACCEPTED });
  approve();
  await screen.findByText(APPROVED_TEXT);
  // A look before each save and one after the refusal; nothing is left to settle.
  expect(mocks.list).toHaveBeenCalledTimes(reads + 3);
  expect(mocks.create).toHaveBeenCalledTimes(2);
});

it.each([
  ["the same values", {}],
  ["other values", { air_temp: "0290" }],
])(
  "asks before a colleague's draft with %s is replaced after a refused approval",
  async (_what, other) => {
    checked([]);
    mocks.create.mockResolvedValue({ data: SAVED });
    mocks.accept.mockImplementation(() => {
      registerHolds({
        ...SAVED,
        actor_id: "user-colleague",
        actor_name: "Duty observer",
        body: { ...checkedValues(), ...other },
        id: "obs-2",
        updated_at: "2026-11-08T12:09:00Z",
      });
      return Promise.resolve(CONFLICT);
    });
    await openEntryForm();
    approve();
    await screen.findByText(CHANGED_ENTRY);
    approve();
    const question = await screen.findByRole("alertdialog");
    expect(question.textContent).toContain(
      "The entry for 2026-11-08 12:00 UTC by Duty observer is a draft."
    );
    // Nothing is saved, replaced or approved without the answer.
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.correct).not.toHaveBeenCalled();
    expect(mocks.accept).toHaveBeenCalledTimes(1);
  }
);

const CONTINUE_ENTRY = /^Continue \d\d:00 UTC$/u;
const EARLIER_APPROVED =
  /The earlier values were approved\. Your changes are not saved/u;
const SEND_HISTORY_UNREADABLE =
  /Approved\. Check the send history for WIS2 and email\./u;
const EMAIL_REASON = /Email needs an accepted observation/u;

function editAirTemperature() {
  fireEvent.change(screen.getByLabelText("Air Temperature (TTT)"), {
    target: { value: "5" },
  });
}

it.each([false, true])(
  "keeps an unclear approval unconfirmed when the next check fails (answered: %s)",
  async (answered) => {
    checked([]);
    mocks.create.mockResolvedValue({ data: SAVED });
    mocks.accept.mockRejectedValue(new Error("network"));
    await openEntryForm();
    approve();
    await screen.findByText(UNCONFIRMED);
    if (answered)
      checked(
        [
          {
            code: "bad",
            field: "wind_dir",
            message: "Bad wind direction",
            severity: "error",
          },
        ],
        false
      );
    else mocks.validate.mockResolvedValue({ error: { detail: "unavailable" } });

    await act(async () => approve());

    expect(screen.queryByText(NOT_APPROVED)).toBeNull();
    expect(screen.getByText(CHECK_SAVED_HOUR)).toBeInTheDocument();
    expect(mocks.accept).toHaveBeenCalledTimes(1);
  }
);

it("Save draft after an unclear accept refuses to save while the register cannot say", async () => {
  checked([]);
  mocks.create.mockResolvedValue({ data: SAVED });
  mocks.accept.mockRejectedValue(new Error("network"));
  await openEntryForm();

  approve();
  await waitFor(() => expect(screen.getByText(UNCONFIRMED)).toBeTruthy());
  const listCalls = mocks.list.mock.calls.length;
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));

  // The save first asks the register what holds the hour.
  await waitFor(() =>
    expect(mocks.list.mock.calls.length).toBeGreaterThan(listCalls)
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(mocks.create).toHaveBeenCalledTimes(1);
  expect(mocks.correct).not.toHaveBeenCalled();
  expect(mocks.accept).toHaveBeenCalledTimes(1);
});

it("takes no edit while it asks the register about an approval without an answer", async () => {
  checked([]);
  mocks.create.mockResolvedValue({ data: SAVED });
  mocks.accept.mockRejectedValue(new Error("network"));
  await openEntryForm();
  approve();
  await screen.findByText(UNCONFIRMED);

  let answer: (value: object) => void = () => undefined;
  mocks.list.mockReturnValue(
    new Promise((resolve) => {
      answer = resolve;
    })
  );
  clickButton("Save draft");
  await waitFor(() => expect(isEnabled("Saving…")).toBe(false));
  const metar = screen.getByLabelText(
    "METAR or SPECI as sent"
  ) as HTMLInputElement;
  expect(metar.disabled).toBe(true);

  answer({ error: { detail: "down" } });
  await waitFor(() => expect(isEnabled("Save draft")).toBe(true));
  expect(metar.disabled).toBe(false);
  expect(mocks.create).toHaveBeenCalledTimes(1);
});

it("Save draft after an unclear accept, once the register holds it approved, does not correct it", async () => {
  checked([]);
  mocks.create.mockResolvedValue({ data: SAVED });
  mocks.accept.mockRejectedValue(new Error("network"));
  await openEntryForm();

  approve();
  await waitFor(() => expect(screen.getByText(UNCONFIRMED)).toBeTruthy());
  mocks.list.mockResolvedValue({ data: { observations: [ACCEPTED] } });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));

  await waitFor(() => expect(screen.getByText(APPROVED_TEXT)).toBeTruthy());
  expect(mocks.create).toHaveBeenCalledTimes(1);
  expect(mocks.correct).not.toHaveBeenCalled();
});

it("an edit after an unclear accept that the register approved says the earlier values were approved, not the new ones", async () => {
  checked([]);
  mocks.create.mockResolvedValue({ data: SAVED });
  mocks.accept.mockRejectedValue(new Error("network"));
  await openEntryForm();

  approve();
  await waitFor(() => expect(screen.getByText(UNCONFIRMED)).toBeTruthy());
  editAirTemperature();
  mocks.list.mockResolvedValue({ data: { observations: [ACCEPTED] } });
  approve();

  await waitFor(() => expect(screen.getByText(EARLIER_APPROVED)).toBeTruthy());
  expect(screen.getByText(DRAFT_LABEL)).toBeTruthy();
  expect(screen.queryByText(APPROVED_TEXT)).toBeNull();
  expect(mocks.create).toHaveBeenCalledTimes(1);
  expect(mocks.correct).not.toHaveBeenCalled();
  expect(mocks.accept).toHaveBeenCalledTimes(1);
});

it("keeps the whole form locked for an approval run, even while its visible status has moved on", async () => {
  checked([]);
  mocks.create
    .mockResolvedValueOnce({ data: SAVED })
    .mockReturnValue(new Promise(() => undefined));
  mocks.accept.mockRejectedValue(new Error("network"));
  await openEntryForm();

  approve();
  await waitFor(() => expect(screen.getByText(UNCONFIRMED)).toBeTruthy());
  // The register says the first try is only a draft, so the next run saves and
  // approves the values shown; the save never returns.
  mocks.list.mockResolvedValue({ data: { observations: [SAVED] } });
  approve();

  await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(2));
  const metar = screen.getByLabelText(
    "METAR or SPECI as sent"
  ) as HTMLInputElement;
  expect(metar.disabled).toBe(true);
});

it("closes the confirmation when the station amounts change, so the notes shown are the notes checked", async () => {
  let loadSettings: (value: unknown) => void = () => undefined;
  mocks.settings.mockReturnValue(
    new Promise((resolve) => {
      loadSettings = resolve;
    })
  );
  checked([
    { code: "c", field: "wind_gust", message: "A note", severity: "warning" },
  ]);
  await openEntryForm();

  approve();
  await screen.findByRole("alertdialog");
  act(() => {
    loadSettings({
      data: {
        pending: [],
        qfe_offset_hpa: 0.3,
        qnh_offset_hpa: 0.1,
        sea_level_offset_hpa: 1,
        station_id: "78958",
        total_correction_hpa: 0,
      },
    });
  });

  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(mocks.accept).not.toHaveBeenCalled();
});

it("Escape closes the approval confirmation and approves nothing", async () => {
  checked([
    { code: "c", field: "wind_gust", message: "A note", severity: "warning" },
  ]);
  await openEntryForm();

  approve();
  const dialog = await screen.findByRole("alertdialog");
  // The dialog handles Escape on itself, so wait until focus has moved into
  // it; a key sent to the document before that reaches nothing.
  await waitFor(() =>
    expect(dialog.contains(document.activeElement)).toBe(true)
  );
  fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });

  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.accept).not.toHaveBeenCalled();
});

it("still says approved when the send history cannot be read", async () => {
  checked([]);
  mocks.create.mockResolvedValue({ data: SAVED });
  mocks.accept.mockResolvedValue({ data: ACCEPTED });
  mocks.sends.mockRejectedValue(new Error("network"));
  await openEntryForm();

  approve();

  await waitFor(() =>
    expect(screen.getByText(SEND_HISTORY_UNREADABLE)).toBeTruthy()
  );
  expect(mocks.accept).toHaveBeenCalledTimes(1);
});

it("still says approved when the send history call returns no data", async () => {
  checked([]);
  mocks.create.mockResolvedValue({ data: SAVED });
  mocks.accept.mockResolvedValue({ data: ACCEPTED });
  mocks.sends.mockResolvedValue({});
  await openEntryForm();

  approve();

  await waitFor(() =>
    expect(screen.getByText(SEND_HISTORY_UNREADABLE)).toBeTruthy()
  );
});

it("Email waits for an accepted observation and is disabled with the reason until then", async () => {
  checked([]);
  mocks.create.mockResolvedValue({ data: SAVED });
  mocks.accept.mockResolvedValue({ data: ACCEPTED });
  await openEntryForm();

  expect(isEnabled("Email observation")).toBe(false);
  expect(screen.getByText(EMAIL_REASON)).toBeTruthy();

  approve();
  await waitFor(() => expect(screen.getByText(APPROVED_TEXT)).toBeTruthy());
  expect(isEnabled("Email observation")).toBe(true);
  expect(screen.queryByText(EMAIL_REASON)).toBeNull();

  editAirTemperature();
  expect(isEnabled("Email observation")).toBe(false);
});

it("emails an approved hour that is older than the newest 24", async () => {
  checked([]);
  mocks.email.mockResolvedValue({ data: QUEUED });
  await openEntryForm(newerHours());
  // Only the look at who holds the hour finds it.
  mocks.list.mockImplementation(() =>
    Promise.resolve({
      data: { observations: [{ ...ACCEPTED, body: checkedValues() }] },
    })
  );
  approve();
  await screen.findByText(APPROVED_TEXT);
  clickButton("Email observation");
  clickButton("Confirm");
  await waitFor(() => expect(mocks.email).toHaveBeenCalledTimes(1));
  expect(mocks.email.mock.calls[0]?.[0]).toMatchObject({
    path: { observation_id: ACCEPTED.id },
  });
  expect(mocks.create).not.toHaveBeenCalled();
});

it("says who can correct when the account may not replace an entry", async () => {
  mocks.access.mockReturnValue({
    data: { is_superuser: false, permission_keys: ["eregister.observe"] },
  });
  await openHeldHour({ ...SAVED, actor_name: "Duty observer" });
  clickButton("Save draft");
  const question = await screen.findByRole("alertdialog");
  expect(question.textContent).toContain(
    "Your values are not saved: your account cannot correct an entry. Someone with the eRegister observer role can."
  );
  expect(screen.queryByRole("button", { name: REPLACE })).toBeNull();
  clickButton("Go back");
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(mocks.create).not.toHaveBeenCalled();
});

it("hides approve and the hand sends from an observer without their keys (#3424)", async () => {
  mocks.access.mockReturnValue({
    data: { is_superuser: false, permission_keys: ["eregister.observe"] },
  });
  checked([]);
  await openEntryForm();

  expect(screen.queryByRole("button", { name: "Save and approve" })).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Email observation" })
  ).toBeNull();
  expect(screen.queryByRole("button", { name: "Send last obs" })).toBeNull();
  expect(screen.queryByText(EMAIL_REASON)).toBeNull();
  expect(screen.getByRole("button", { name: "Save draft" })).toBeTruthy();
});

it("shows each action to the holder of its key alone (#3424)", async () => {
  mocks.access.mockReturnValue({
    data: {
      is_superuser: false,
      permission_keys: ["eregister.observe", "eregister.observations.accept"],
    },
  });
  checked([]);
  await openEntryForm();

  expect(screen.getByRole("button", { name: "Save and approve" })).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "Email observation" })
  ).toBeNull();
});

// Every observation starts empty (#3041).
const AIR = "Air Temperature (TTT)";
const HOUR_BOX = "Date-Time GMT (YYGG)";
const NOT_SAVED_YET = /The observation of 2026-11-08 12:00 UTC is not saved/u;
const OTHER_HOUR = /These readings are from 2026-11-08 12:00 UTC/u;
const APPROVAL_NOT_SENT =
  /Saved as a draft\. You are offline: the approval was not sent/u;
const NOT_STORED = /Draft could not be saved/u;
const NOT_CHECKED =
  "Not saved: the checks could not run. What you typed is still here. Try again.";
const REJECTED_SINCE =
  /The entry for this hour was rejected in the meantime, so nothing was saved/u;
const ANY_OTHER_HOUR = /These readings are from/u;
const TOO_EARLY = /is in the future/u;
const SEND_QUEUED = "Queued for WIS2 12:00Z";
const CHECKS_PASSED = /WMO checks passed for the current workbook/u;
const FIRST_OF_DECEMBER_HELD = /The entry for 2026-12-01 00:00 UTC/u;
const THEIRS_APPROVED = /is approved\. Your values replace it/u;

const boxValue = (label: string) =>
  (screen.getByLabelText(label) as HTMLInputElement).value;
const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
const isDisabled = (name: string) =>
  (screen.getByRole("button", { name }) as HTMLButtonElement).disabled;

describe("a new observation", () => {
  beforeEach(() => {
    checked([]);
    mocks.create.mockResolvedValue({ data: SAVED });
  });

  async function keyAir(value = "284") {
    await openEntryForm();
    fireEvent.change(screen.getByLabelText(AIR), { target: { value } });
  }

  it("keeps the newer hour first after a late save", async () => {
    const late = {
      ...SAVED,
      id: "late-hour",
      created_at: "2026-11-08T12:10:00Z",
      observed_at: "2026-11-08T11:00:00Z",
      coded: "AAXX late hour",
    };
    const newest = {
      ...ACCEPTED,
      coded: "AAXX newer hour",
      body: { time_mark_anemograph: "1215" },
    };
    mocks.create.mockResolvedValue({ data: late });
    await openEntryForm([newest]);
    registerHolds();
    fireEvent.change(screen.getByLabelText(HOUR_BOX), {
      target: { value: "0811" },
    });
    fireEvent.change(screen.getByLabelText(AIR), { target: { value: "284" } });
    press("Save draft");
    await screen.findByText(DRAFT_SAVED);
    expect(mocks.create.mock.calls[0]?.[0].body.observed_at).toBe(
      "2026-11-08T11:00:00.000Z"
    );

    press("Observation archive");
    expect(
      screen.getByText("Last observation").parentElement
    ).toHaveTextContent("2026-11-08 12:00 UTC");
    expect(screen.getByText("1215")).toBeVisible();
    expect(screen.getByText(codedReport(newest.coded))).toBeVisible();
    press("View all (2)");
    expect(screen.getByText(codedReport(late.coded))).toBeVisible();
  });

  it("starts empty at the current hour after the last one was approved", async () => {
    mocks.accept.mockResolvedValue({ data: ACCEPTED });
    await keyAir();
    approve();
    await waitFor(() => expect(screen.getByText(APPROVED_TEXT)).toBeTruthy());

    press("Observation archive");
    vi.setSystemTime(new Date("2026-11-08T13:05:00Z"));
    press("New observation");

    expect(boxValue(AIR)).toBe("");
    expect(boxValue(HOUR_BOX)).toBe("0813");
    expect(screen.queryByText(APPROVED_TEXT)).toBeNull();
    press("Validate observation");
    await waitFor(() => expect(mocks.validate).toHaveBeenCalledTimes(3));
    const sent = mocks.validate.mock.calls[2]?.[0].body;
    expect(sent.workbook.air_temp).toBe("");
    expect(sent.observed_at).toBe("2026-11-08T13:00:00.000Z");
  });

  describe("after an approval of the last hour without an answer", () => {
    const NEXT = {
      ...SAVED,
      id: "obs-next",
      observed_at: "2026-11-08T13:00:00Z",
    };

    async function openNextHour(lastHour: object[]) {
      mocks.accept.mockRejectedValueOnce(new Error("network"));
      await keyAir();
      approve();
      await screen.findByText(UNCONFIRMED);
      press("Observation archive");
      vi.setSystemTime(new Date("2026-11-08T13:05:00Z"));
      press("New observation");

      const last = Date.parse(SAVED.observed_at);
      mocks.list.mockImplementation(({ query }) =>
        Promise.resolve({
          data: {
            observations:
              Date.parse(query.observed_at) === last ? lastHour : [],
          },
        })
      );
      mocks.create.mockResolvedValue({ data: NEXT });
      mocks.accept.mockResolvedValue({ data: { ...NEXT, state: "accepted" } });
      fireEvent.change(screen.getByLabelText(AIR), {
        target: { value: "290" },
      });
    }

    const savedNext = () => mocks.create.mock.calls[1]?.[0].body;

    it.each([
      ["is still not known", []],
      ["turned out approved", [ACCEPTED]],
    ])(
      "saves and approves the next hour when the last one %s",
      async (_, last) => {
        await openNextHour(last);
        approve();
        await screen.findByText(APPROVED_TEXT);
        expect(savedNext()).toMatchObject({
          body: { air_temp: "290" },
          observed_at: "2026-11-08T13:00:00.000Z",
        });
        expect(mocks.accept.mock.calls[1]?.[0]).toMatchObject({
          path: { observation_id: NEXT.id },
        });
        expect(mocks.correct).not.toHaveBeenCalled();
      }
    );

    it("saves a draft of the next hour", async () => {
      await openNextHour([]);
      press("Save draft");
      await screen.findByText(DRAFT_SAVED);
      expect(savedNext().observed_at).toBe("2026-11-08T13:00:00.000Z");
    });
  });

  it("takes the hour when it is pressed, not when the page was opened", async () => {
    mocks.list.mockResolvedValue({ data: { observations: [] } });
    render(<ERegister keepsTyped />);
    await screen.findByText("No saved observations yet");

    vi.setSystemTime(new Date("2026-11-08T13:05:00Z"));
    press("New observation");
    expect(boxValue(HOUR_BOX)).toBe("0813");
  });

  it("offers to go on with readings nobody saved and names their hour", async () => {
    await keyAir();
    press("Observation archive");

    expect(
      screen.queryByRole("button", { name: "New observation" })
    ).toBeNull();
    expect(screen.getByText(NOT_SAVED_YET)).toBeTruthy();
    press("Continue 12:00 UTC");
    expect(boxValue(AIR)).toBe("284");

    press("Observation archive");
    press("Remove it and start empty");
    expect(boxValue(AIR)).toBe("");
    press("Observation archive");
    expect(
      screen.getByRole("button", { name: "New observation" })
    ).toBeTruthy();
  });

  it("waits for a save that still runs, so its answer never lands on the new form", async () => {
    let answer: (value: object) => void = () => undefined;
    mocks.create.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      })
    );
    await keyAir();
    press("Save draft");
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));

    press("Observation archive");
    expect(isDisabled("Remove it and start empty")).toBe(true);
    await act(async () => answer({ data: SAVED }));
    expect(isDisabled("New observation")).toBe(false);
    expect(screen.queryByText(NOT_SAVED_YET)).toBeNull();
  });

  it("drops the answer of a check that was asked for the last form", async () => {
    let answer: (value: object) => void = () => undefined;
    mocks.validate.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      })
    );
    await keyAir();
    press("Validate observation");
    await waitFor(() => expect(mocks.validate).toHaveBeenCalledTimes(1));

    press("Observation archive");
    press("Remove it and start empty");
    const issue = {
      code: "missing_value",
      field: "wind_dir",
      message: "The wind direction is missing.",
      severity: "warning",
    };
    await act(async () => answer({ data: { issues: [issue], valid: true } }));
    expect(screen.queryByText(issue.message, { exact: false })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Validate observation" })
    ).toBeTruthy();
  });

  it("asks before new readings take the place of the observer's own draft", async () => {
    // The register answers a second save of an own draft with 200, not with 409.
    const own = { ...SAVED, actor_id: "user-me", actor_name: "Test Observer" };
    mocks.create.mockImplementation(() => {
      registerHolds(own);
      return Promise.resolve({ data: own, response: { status: 200 } });
    });
    mocks.correct.mockResolvedValue({ data: CORRECTION });
    await keyAir();
    press("Save draft");
    await screen.findByText(DRAFT_SAVED);

    press("Observation archive");
    vi.setSystemTime(new Date("2026-11-08T12:50:00Z"));
    press("New observation");
    fireEvent.change(screen.getByLabelText(AIR), { target: { value: "301" } });
    press("Save draft");

    const question = await screen.findByRole("alertdialog");
    expect(question.textContent).toContain(
      "The entry for 2026-11-08 12:00 UTC by you is a draft."
    );
    expect(mocks.create).toHaveBeenCalledTimes(1);
    press(REPLACE);
    await screen.findByText(DRAFT_SAVED);
    // As a correction, so the readings of 12:00 stay listed.
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.correct.mock.calls[0]?.[0]).toMatchObject({
      body: { body: { air_temp: "301" } },
      path: { observation_id: own.id },
    });
  });

  it("saves its own draft again without a question, unless it changed meanwhile", async () => {
    mocks.create.mockImplementation(() => {
      registerHolds(SAVED);
      return Promise.resolve({ data: SAVED, response: { status: 200 } });
    });
    await keyAir();
    press("Save draft");
    await screen.findByText(DRAFT_SAVED);
    fireEvent.change(screen.getByLabelText(AIR), { target: { value: "285" } });
    press("Save draft");
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(2));
    await screen.findByText(DRAFT_SAVED);
    expect(screen.queryByRole("alertdialog")).toBeNull();

    // Saved again in another tab: the same entry with other values.
    registerHolds({ ...SAVED, updated_at: "2026-11-08T12:09:00Z" });
    fireEvent.change(screen.getByLabelText(AIR), { target: { value: "286" } });
    press("Save draft");
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    expect(mocks.create).toHaveBeenCalledTimes(2);
    expect(mocks.correct).not.toHaveBeenCalled();
  });

  it("no longer says that the draft is saved after a later edit", async () => {
    await keyAir();
    press("Save draft");
    await screen.findByText(DRAFT_SAVED);
    fireEvent.change(screen.getByLabelText(AIR), { target: { value: "285" } });
    expect(screen.queryByText(DRAFT_SAVED)).toBeNull();
  });

  it("asks when another tab of the same account saved the empty hour first", async () => {
    const other = { ...SAVED, actor_id: "user-me", body: { air_temp: "301" } };
    // Without the question what the form saw, the register updates an own draft in place.
    mocks.create.mockImplementation(({ query }) => {
      registerHolds(other);
      return Promise.resolve(
        query?.expect_empty
          ? CONFLICT
          : { data: SAVED, response: { status: 200 } }
      );
    });
    await keyAir();
    press("Save draft");
    const question = await screen.findByRole("alertdialog");
    expect(question.textContent).toContain("by you is a draft");
    expect(screen.queryByText(DRAFT_SAVED)).toBeNull();
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });

  it("takes the same values saved in another tab as its own draft, not as a correction", async () => {
    const other = {
      ...SAVED,
      actor_id: "user-me",
      updated_at: "2026-11-08T12:09:00Z",
    };
    mocks.create.mockImplementation(({ body }) => {
      registerHolds({ ...other, body: body.body });
      return Promise.resolve(CONFLICT);
    });
    mocks.accept.mockResolvedValue({ data: { ...other, state: "accepted" } });
    await keyAir();
    approve();
    await screen.findByText(APPROVED_TEXT);
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.correct).not.toHaveBeenCalled();
    expect(mocks.accept.mock.calls[0]?.[0]).toMatchObject({
      body: { updated_at: other.updated_at },
      path: { observation_id: other.id },
    });
  });

  it("can be used again when the register does not answer in time", async () => {
    const limit = new AbortController();
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(limit.signal);
    await keyAir();
    mocks.list.mockImplementation(
      ({ signal }) =>
        new Promise((_answer, reject) => {
          signal?.addEventListener("abort", () => reject(signal.reason));
        })
    );
    const before = mocks.list.mock.calls.length;
    press("Save draft");
    await waitFor(() =>
      expect(mocks.list.mock.calls.length).toBeGreaterThan(before)
    );
    expect(isDisabled("Save and approve")).toBe(true);
    limit.abort(new DOMException("No answer", "TimeoutError"));
    expect(await screen.findByText(NOT_STORED)).toBeTruthy();
    expect(isDisabled("Save and approve")).toBe(false);
    expect(mocks.create).not.toHaveBeenCalled();
    timeout.mockRestore();
  });

  describe("when the check before saving fails", () => {
    const limit = { now: new AbortController() };
    const FAILURES: [string, (call: { signal?: AbortSignal }) => unknown][] = [
      [
        "gives no answer in time",
        ({ signal }) =>
          new Promise((_answer, reject) => {
            signal?.addEventListener("abort", () => reject(signal.reason));
            limit.now.abort(new DOMException("No answer", "TimeoutError"));
          }),
      ],
      [
        "answers with an error",
        () =>
          Promise.resolve({
            error: { detail: "x" },
            response: { status: 500 },
          }),
      ],
      [
        "cannot be reached",
        () => Promise.reject(new TypeError("Failed to fetch")),
      ],
    ];

    beforeEach(() => {
      limit.now = new AbortController();
      vi.spyOn(AbortSignal, "timeout").mockImplementation(
        () => limit.now.signal
      );
    });
    afterEach(() => {
      vi.mocked(AbortSignal.timeout).mockRestore();
    });

    it.each(FAILURES)(
      "says that the draft is not saved: it %s",
      async (_what, answer) => {
        await keyAir();
        mocks.validate.mockImplementation(answer);
        press("Save draft");
        expect(await screen.findByText(NOT_CHECKED)).toBeTruthy();
        expect(mocks.create).not.toHaveBeenCalled();
        expect(boxValue(AIR)).toBe("284");
        expect(isDisabled("Save draft")).toBe(false);

        // The next try saves, and the message is gone.
        limit.now = new AbortController();
        checked([]);
        press("Save draft");
        expect(await screen.findByText(DRAFT_SAVED)).toBeTruthy();
        expect(screen.queryByText(NOT_CHECKED)).toBeNull();
      }
    );

    it("hands on a refusal when it asks who holds the hour", async () => {
      await keyAir();
      const response = { status: 401 };
      mocks.list.mockResolvedValue({ error: { detail: "x" }, response });
      press("Save draft");
      expect(await screen.findByText(NOT_STORED)).toBeTruthy();
      expect(mocks.refused).toHaveBeenCalledWith(response);
      expect(mocks.create).not.toHaveBeenCalled();
      expect(boxValue(AIR)).toBe("284");
    });

    it("lists what a page from before an update has to do", async () => {
      await keyAir();
      mocks.validate.mockResolvedValue({ data: OLD_REGISTER_PAGE });
      press("Save draft");
      expect((await screen.findByRole("alert")).textContent).toContain(
        "This page: it is older than the last update"
      );
      expect(mocks.create).not.toHaveBeenCalled();
    });

    it("no longer says so after a check that could run", async () => {
      await keyAir();
      mocks.validate.mockRejectedValueOnce(new TypeError("Failed to fetch"));
      press("Save draft");
      await screen.findByText(NOT_CHECKED);
      press("Validate observation");
      await screen.findByText("WMO checks passed for the current workbook.");
      expect(screen.queryByText(NOT_CHECKED)).toBeNull();
    });

    it("says that a check could not run after a saved draft too", async () => {
      await keyAir();
      press("Save draft");
      await screen.findByText(DRAFT_SAVED);
      mocks.validate.mockRejectedValueOnce(new TypeError("Failed to fetch"));
      press("Validate observation");
      expect(
        await screen.findByText("The checks could not run. Try again.")
      ).toBeTruthy();
      expect(screen.getByText(DRAFT_SAVED)).toBeTruthy();
    });

    it.each(FAILURES)(
      "says so when only the check was asked for: it %s",
      async (_what, answer) => {
        await keyAir();
        mocks.validate.mockImplementation(answer);
        press("Validate observation");
        expect(
          await screen.findByText("The checks could not run. Try again.")
        ).toBeTruthy();
        expect(screen.queryByText(NOT_CHECKED)).toBeNull();
      }
    );

    it("lists the errors of a draft that was checked, without that message", async () => {
      await keyAir();
      checked(
        [{ code: "x", field: "air_temp", message: "Not a temperature" }],
        false
      );
      press("Save draft");
      expect(await screen.findByText("Error · fix before saving")).toBeTruthy();
      expect(screen.queryByText(NOT_CHECKED)).toBeNull();
      expect(mocks.create).not.toHaveBeenCalled();
    });
  });

  describe("when another tab changed and approved the draft and its own answer is lost", () => {
    const MINE = { ...SAVED, body: { air_temp: "280" } };
    const THEIRS = {
      ...ACCEPTED,
      body: { air_temp: "300" },
      updated_at: "2026-11-08T12:09:00Z",
    };

    it("does not call its own values approved, and asks before it replaces the others", async () => {
      mocks.create.mockResolvedValue({ data: MINE });
      unclearAccept(THEIRS);
      await keyAir("280");
      approve();
      expect(await screen.findByText(OTHERS_APPROVED)).toBeTruthy();
      expect(screen.queryByText(APPROVED_TEXT)).toBeNull();
      expect(screen.queryByText(DRAFT_SAVED)).toBeNull();

      approve();
      const question = await screen.findByRole("alertdialog");
      expect(question.textContent).toContain("is approved.");
      expect(mocks.create).toHaveBeenCalledTimes(1);
      expect(mocks.correct).not.toHaveBeenCalled();
      expect(mocks.accept).toHaveBeenCalledTimes(1);
    });

    it.each(["Save and approve", "Save draft"])(
      "asks at the next %s when the register could be read only then",
      async (button) => {
        mocks.create.mockResolvedValue({ data: MINE });
        mocks.accept.mockRejectedValue(new Error("network"));
        await keyAir("280");
        approve();
        await screen.findByText(UNCONFIRMED);

        registerHolds(THEIRS);
        press(button);
        const question = await screen.findByRole("alertdialog");
        expect(question.textContent).toContain("is approved.");
        expect(screen.queryByText(APPROVED_TEXT)).toBeNull();
        expect(screen.queryByText(EARLIER_APPROVED)).toBeNull();
        expect(mocks.create).toHaveBeenCalledTimes(1);
      }
    );

    it("says that the entry was changed when the other values are a draft", async () => {
      mocks.create.mockResolvedValue({ data: MINE });
      unclearAccept({ ...THEIRS, state: "draft" });
      await keyAir("280");
      approve();
      expect(await screen.findByText(CHANGED_ENTRY)).toBeTruthy();
      expect(screen.queryByText(SAVED_AS_DRAFT)).toBeNull();
    });
  });

  it("asks when its own draft was saved in another tab just before the save", async () => {
    mocks.create.mockImplementationOnce(() => {
      registerHolds(SAVED);
      return Promise.resolve({ data: SAVED });
    });
    await keyAir();
    press("Save draft");
    await screen.findByText(DRAFT_SAVED);
    const edited = {
      ...SAVED,
      body: { air_temp: "301" },
      updated_at: "2026-11-08T12:09:00Z",
    };
    mocks.create.mockImplementationOnce(({ query }) => {
      registerHolds(edited);
      const stale = query && query.updated_at !== edited.updated_at;
      return Promise.resolve(stale ? CONFLICT : { data: SAVED });
    });
    fireEvent.change(screen.getByLabelText(AIR), { target: { value: "285" } });
    press("Save draft");
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    expect(mocks.create.mock.calls[1]?.[0].query).toEqual({
      updated_at: SAVED.updated_at,
    });
  });

  it("sends nothing for the values approved here once another tab approved others in the same entry", async () => {
    mocks.accept.mockResolvedValue({
      data: { ...ACCEPTED, body: { air_temp: "284" } },
    });
    await keyAir();
    approve();
    await screen.findByText(APPROVED_TEXT);
    expect(isDisabled("Email observation")).toBe(false);

    registerHolds({
      ...ACCEPTED,
      body: { air_temp: "300" },
      updated_at: "2026-11-08T12:09:00Z",
    });
    press("Save draft");
    await screen.findByRole("alertdialog");
    press("Go back");
    expect(isDisabled("Email observation")).toBe(true);
    // The other send saves first, so it asks about the other values once more.
    press("Send last obs");
    press("Confirm");
    await screen.findByRole("alertdialog");
    expect(mocks.publish).not.toHaveBeenCalled();
    expect(mocks.email).not.toHaveBeenCalled();
  });

  describe("when the page could not read the station amounts", () => {
    // The register works these out; without the amounts the form cannot.
    const stored = (values: object) => ({
      ...values,
      msl_pressure: "0138",
      station_pressure: "0128",
    });

    beforeEach(() => {
      mocks.validate.mockImplementation(({ body }) =>
        Promise.resolve({
          data: { issues: [], normalized: stored(body.workbook), valid: true },
        })
      );
      mocks.create.mockImplementation(({ body }) =>
        Promise.resolve({ data: { ...SAVED, body: stored(body.body) } })
      );
      mocks.accept.mockImplementation(() => {
        const [saved] = mocks.create.mock.calls.at(-1) ?? [];
        const entry = { ...ACCEPTED, body: stored(saved.body.body) };
        registerHolds(entry);
        return Promise.resolve({ data: entry });
      });
    });

    it("knows its own approved values again", async () => {
      await keyAir();
      approve();
      await screen.findByText(APPROVED_TEXT);
      const looks = mocks.list.mock.calls.length;
      press("Save draft");
      await waitFor(() => {
        expect(mocks.list.mock.calls.length).toBeGreaterThan(looks);
        expect(isDisabled("Save draft")).toBe(false);
      });
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(isDisabled("Email observation")).toBe(false);
      expect(mocks.create).toHaveBeenCalledTimes(1);
    });

    it("says approved when a colleague approved exactly these values first", async () => {
      const accept = mocks.accept.getMockImplementation();
      mocks.accept.mockImplementation(async () => {
        await accept?.();
        return CONFLICT;
      });
      await keyAir();
      approve();
      await screen.findByText(APPROVED_TEXT);
    });

    it("knows an hour that was approved before the page was opened", async () => {
      mocks.validate.mockImplementation(({ body }) => {
        const normalized = stored(body.workbook);
        const bookkeeping = {
          source: "eregister-workbook",
          validation: "pending_wmo_encoder",
        };
        registerHolds({ ...ACCEPTED, body: { ...normalized, ...bookkeeping } });
        return Promise.resolve({
          data: { issues: [], normalized, valid: true },
        });
      });
      await keyAir();
      press("Save draft");
      await screen.findByText(ALREADY_APPROVED);
      expect(mocks.create).not.toHaveBeenCalled();
    });
  });

  describe("the suggested METAR", () => {
    const PLAIN = "METAR TGPY 081200Z CHECKED=";
    const MARKED = "METAR COR TGPY 081200Z CHECKED=";
    const APPROVED = {
      ...ACCEPTED,
      body: { air_temp: "300" },
      bufr: { base64: "QlVGUg==", valid: true },
      qc_at: "2026-11-08T12:03:00Z",
    };
    const DRAFT = { ...SAVED, body: { air_temp: "300" } };
    const REPLACEMENT = { ...CORRECTION, supersedes_id: SAVED.id };

    beforeEach(() => {
      // As the API does: the mark comes only when the check says "correction".
      mocks.validate.mockImplementation(({ body }) =>
        Promise.resolve({
          data: {
            expected_metar: body.is_correction ? MARKED : PLAIN,
            issues: [],
            valid: true,
          },
        })
      );
      mocks.correct.mockResolvedValue({ data: REPLACEMENT });
    });

    async function keyOver(...held: object[]) {
      await openEntryForm(held);
      fireEvent.change(screen.getByLabelText(AIR), {
        target: { value: "284" },
      });
    }

    it("has COR when an approved hour is corrected, before and after the save", async () => {
      await keyOver(APPROVED);
      expect(
        screen.getByText(codedReport(SUGGESTED_METAR)).textContent
      ).toContain("METAR COR ");
      press("Validate observation");
      await screen.findByText(codedReport(MARKED));

      press("Save draft");
      await screen.findByRole("alertdialog");
      press(REPLACE);
      await screen.findByText(DRAFT_SAVED);
      fireEvent.change(screen.getByLabelText(AIR), {
        target: { value: "286" },
      });
      press("Validate observation");
      await screen.findByText(codedReport(MARKED));
      expect(screen.queryByText(codedReport(PLAIN))).toBeNull();
    });

    it("keeps COR after the correction of an hour older than the newest 24", async () => {
      await keyOver(...newerHours());
      registerHolds(APPROVED);
      press("Save draft");
      await screen.findByRole("alertdialog");
      press(REPLACE);
      await screen.findByText(DRAFT_SAVED);

      fireEvent.change(screen.getByLabelText(AIR), {
        target: { value: "286" },
      });
      press("Validate observation");
      await screen.findByText(codedReport(MARKED));
      expect(screen.queryByText(codedReport(PLAIN))).toBeNull();
    });

    it("gets COR with the question when the form did not know of the approved hour", async () => {
      await keyOver();
      press("Validate observation");
      await screen.findByText(codedReport(PLAIN));

      registerHolds(APPROVED);
      press("Save draft");
      await screen.findByRole("alertdialog");
      expect(screen.queryByText(codedReport(PLAIN))).toBeNull();
      expect(
        screen.getByText(codedReport(SUGGESTED_METAR)).textContent
      ).toContain("METAR COR ");
      press(REPLACE);
      await screen.findByText(DRAFT_SAVED);
      expect(screen.getByText(codedReport(MARKED))).toBeTruthy();
    });

    it("gets COR when a colleague approves the entry in the moment of the correction", async () => {
      await keyOver(DRAFT);
      registerHolds(DRAFT);
      press("Save draft");
      await screen.findByText(REPLACE);
      mocks.correct.mockImplementation(() => {
        registerHolds(APPROVED);
        return Promise.resolve(CONFLICT);
      });
      press(REPLACE);
      await screen.findByText(THEIRS_APPROVED);
      expect(
        screen.getByText(codedReport(SUGGESTED_METAR)).textContent
      ).toContain("METAR COR ");
    });

    it("has COR for a draft that replaced an approved entry", async () => {
      await keyOver(
        { ...REPLACEMENT, body: DRAFT.body },
        { ...APPROVED, state: "superseded" }
      );
      expect(
        screen.getByText(codedReport(SUGGESTED_METAR)).textContent
      ).toContain("METAR COR ");
    });

    it.each([
      ["a new hour", []],
      ["a changed draft", [DRAFT]],
      [
        "another hour than the approved one",
        [{ ...APPROVED, observed_at: "2026-11-08T11:00:00Z" }],
      ],
      [
        "an hour whose entry was rejected",
        [{ ...APPROVED, state: "rejected" }],
      ],
      [
        "a draft that replaced a draft",
        [
          { ...REPLACEMENT, body: DRAFT.body },
          { ...DRAFT, state: "superseded" },
        ],
      ],
      [
        // A save that could not read the station's amounts stores a record without
        // a message.
        "a draft that replaced one with only a failed record",
        [
          { ...REPLACEMENT, body: DRAFT.body },
          {
            ...DRAFT,
            bufr: { base64: null, valid: false },
            state: "superseded",
          },
        ],
      ],
    ])(
      "has no COR for %s, and its date is checked in full",
      async (_, held) => {
        await keyOver(...held);
        expect(
          screen.getByText(codedReport(SUGGESTED_METAR)).textContent
        ).not.toContain("COR");
        press("Validate observation");
        await screen.findByText(codedReport(PLAIN));
        const [call] = mocks.validate.mock.calls.at(-1) ?? [];
        expect(call.body.is_correction).toBe(false);
        expect(screen.queryByText(ADD_BY_HAND)).toBeNull();
      }
    );

    it.each([
      [
        "was rejected or taken up again, or approved before that",
        [{ ...DRAFT, qc_at: APPROVED.qc_at, state: "superseded" }],
      ],
      ["is not in the list", []],
    ])(
      "leaves COR to the observer when the replaced entry %s",
      async (_, replaced) => {
        await keyOver({ ...REPLACEMENT, body: DRAFT.body }, ...replaced);
        expect(screen.getByText(ADD_BY_HAND)).toBeTruthy();
        expect(
          screen.getByText(codedReport(SUGGESTED_METAR)).textContent
        ).not.toContain("COR");
        press("Validate observation");
        await screen.findByText(codedReport(PLAIN));
        const [call] = mocks.validate.mock.calls.at(-1) ?? [];
        expect(call.body.is_correction).toBe(false);
      }
    );

    it("drops the COR when the check shows that these values are the approved ones", async () => {
      // The register works out the pressures. Without the station's amounts only the
      // stored form of the values, which a check returns, shows that they are equal.
      const stored = (values: object) => ({
        ...values,
        msl_pressure: "0138",
        station_pressure: "0128",
      });
      mocks.validate.mockImplementation(({ body }) =>
        Promise.resolve({
          data: {
            expected_metar: body.is_correction ? MARKED : PLAIN,
            issues: [],
            normalized: stored(body.workbook),
            valid: true,
          },
        })
      );
      await keyOver();
      press("Validate observation");
      await screen.findByText(codedReport(PLAIN));
      const keyed = checkedValues();
      cleanup();

      // As the register holds it: what was sent, with what it worked out.
      const body = {
        ...stored(keyed),
        source: "eregister-workbook",
        validation: "pending_wmo_encoder",
      };
      await keyOver({ ...APPROVED, body });
      press("Validate observation");

      expect(await screen.findByText(codedReport(PLAIN))).toBeTruthy();
      expect(screen.queryByText(codedReport(MARKED))).toBeNull();
    });

    it("has no COR when the values just approved are checked once more", async () => {
      mocks.accept.mockResolvedValue({ data: APPROVED });
      await keyAir();
      approve();
      await screen.findByText(APPROVED_TEXT);
      press("Validate observation");
      // The approval checks before its question and before the save.
      await waitFor(() => expect(mocks.validate).toHaveBeenCalledTimes(3));
      expect(mocks.validate.mock.calls[2]?.[0].body.is_correction).toBe(false);
      expect(await screen.findByText(codedReport(PLAIN))).toBeTruthy();
      expect(screen.queryByText(codedReport(MARKED))).toBeNull();
    });
  });

  describe("when somebody rejected the entry meanwhile", () => {
    // Approving would publish what somebody has just turned down.
    async function saysSo(creates: number) {
      expect(await screen.findByText(REJECTED_SINCE)).toBeTruthy();
      expect(mocks.create).toHaveBeenCalledTimes(creates);
      expect(mocks.accept).not.toHaveBeenCalled();
      expect(screen.queryByText(DRAFT_SAVED)).toBeNull();
      // Pressed once more, knowing it: a new entry.
      mocks.create.mockResolvedValue({ data: { ...SAVED, id: "obs-3" } });
      press("Save draft");
      await screen.findByText(DRAFT_SAVED);
      expect(mocks.create).toHaveBeenCalledTimes(creates + 1);
      expect(mocks.create.mock.calls.at(-1)?.[0].query).toEqual({
        expect_empty: true,
      });
    }

    async function saveFirstDraft() {
      await keyAir();
      press("Save draft");
      await screen.findByText(DRAFT_SAVED);
    }

    it("says so instead of approving a new entry", async () => {
      await saveFirstDraft();
      registerHolds();
      approve();
      expect(await screen.findByText(NOT_SAVED)).toBeTruthy();
      await saysSo(1);
    });

    it("says so for an hour older than the newest 24", async () => {
      await openEntryForm(newerHours());
      registerHolds();
      fireEvent.change(screen.getByLabelText(AIR), {
        target: { value: "284" },
      });
      press("Save draft");
      await screen.findByText(DRAFT_SAVED);
      approve();
      await saysSo(1);
    });

    it("says so when it happens between the look and the save", async () => {
      await saveFirstDraft();
      registerHolds(SAVED);
      mocks.create.mockImplementationOnce(() => {
        registerHolds();
        return Promise.resolve(CONFLICT);
      });
      approve();
      await saysSo(2);
    });

    it("says so when the list shows the hour approved", async () => {
      checked([]);
      await openEntryForm([{ ...ACCEPTED, body: { air_temp: "284" } }]);
      fireEvent.change(screen.getByLabelText(AIR), {
        target: { value: "284" },
      });
      registerHolds();
      approve();
      await saysSo(0);
    });

    it("says so after a yes to replace the entry", async () => {
      await keyAir();
      // The list did not have this entry; the question showed it.
      registerHolds({ ...SAVED, actor_name: "Duty observer" });
      press("Save draft");
      await screen.findByRole("alertdialog");
      mocks.correct.mockImplementation(() => {
        registerHolds();
        return Promise.resolve(CONFLICT);
      });
      press(REPLACE);
      await saysSo(0);
    });

    it("says so after Go back from the question", async () => {
      await keyAir();
      registerHolds({ ...SAVED, actor_name: "Duty observer" });
      press("Save draft");
      await screen.findByRole("alertdialog");
      press("Go back");
      registerHolds();
      press("Save draft");
      await saysSo(0);
    });
  });

  it("keeps the readings in the archive when another entry took the place of the draft", async () => {
    await keyAir();
    press("Save draft");
    await screen.findByText(DRAFT_SAVED);
    registerHolds({ ...SAVED, id: "obs-9", actor_name: "Next observer" });
    // Pressed again without an edit: the register no longer holds these values.
    press("Save draft");
    await screen.findByRole("alertdialog");
    press("Go back");
    press("Observation archive");
    expect(screen.getByText(NOT_SAVED_YET)).toBeTruthy();
    expect(screen.getByRole("button", { name: CONTINUE_ENTRY })).toBeTruthy();
  });

  it("does not ask when a save arrived and only its answer was lost", async () => {
    mocks.create.mockImplementationOnce((call) => {
      registerHolds({
        ...SAVED,
        actor_id: "user-me",
        body: call.body.body,
      });
      return Promise.reject(new Error("network"));
    });
    await keyAir();
    press("Save draft");
    await screen.findByText(NOT_STORED);
    press("Save draft");
    await screen.findByText(DRAFT_SAVED);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(mocks.correct).not.toHaveBeenCalled();
  });

  function setSignal(online: boolean) {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(online);
    onlineManager.setOnline(online);
  }

  it("says that a save without signal was not sent, and sends it only when pressed again", async () => {
    mocks.create.mockResolvedValue({ data: SAVED });
    await keyAir();
    setSignal(false);
    try {
      press("Save draft");
      await screen.findByText(NOT_SENT);
      expect(screen.queryByText(NOT_STORED)).toBeNull();
      expect(boxValue(AIR)).toBe("284");
      const checks = mocks.validate.mock.calls.length;
      approve();
      expect(screen.getAllByText(NOT_SENT)).toHaveLength(1);
      expect(mocks.validate).toHaveBeenCalledTimes(checks);
    } finally {
      setSignal(true);
    }
    expect(mocks.create).not.toHaveBeenCalled();
    await waitFor(() => expect(isDisabled("Save draft")).toBe(false));
    press("Save draft");
    await screen.findByText(DRAFT_SAVED);
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(NOT_SENT)).toBeNull();
  });

  it("does not send an approval when the signal goes after the save", async () => {
    mocks.create.mockImplementation(() => {
      setSignal(false);
      return Promise.resolve({ data: SAVED });
    });
    try {
      await keyAir();
      approve();
      await screen.findByText(APPROVAL_NOT_SENT);
    } finally {
      setSignal(true);
    }
    expect(mocks.accept).not.toHaveBeenCalled();
  });

  it("saves nothing while the register cannot say who holds the hour", async () => {
    await keyAir();
    mocks.list.mockResolvedValue({ error: {}, response: { status: 503 } });
    press("Save draft");
    await screen.findByText(NOT_STORED);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.correct).not.toHaveBeenCalled();
  });

  it("drops the answer of a check when the values were edited meanwhile", async () => {
    let answer: (value: object) => void = () => undefined;
    mocks.validate.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      })
    );
    await keyAir();
    press("Validate observation");
    await waitFor(() => expect(mocks.validate).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByLabelText(AIR), { target: { value: "285" } });
    const issue = {
      code: "out_of_range",
      field: "air_temp",
      message: "Air temperature is not possible.",
      severity: "error",
    };
    await act(async () =>
      answer({
        data: { expected_metar: "METAR OLD", issues: [issue], valid: false },
      })
    );
    expect(screen.queryByText(issue.message, { exact: false })).toBeNull();
    expect(screen.queryByText("Checked")).toBeNull();
  });

  it("stays usable when the METAR is edited while the checks run", async () => {
    let answer: (value: object) => void = () => undefined;
    mocks.validate.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      })
    );
    await keyAir();
    press("Validate observation");
    await waitFor(() => expect(mocks.validate).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByLabelText("METAR or SPECI as sent"), {
      target: { value: "METAR TGPY 081200Z" },
    });
    await act(async () => answer({ data: { issues: [], valid: true } }));
    expect(isDisabled("Validate observation")).toBe(false);
    expect(isDisabled("Save and approve")).toBe(false);
    expect(screen.queryByText("Checked")).toBeNull();
  });

  it("keeps the note about another hour when the readings are saved under it", async () => {
    await keyAir();
    press("Save draft");
    await screen.findByText(DRAFT_SAVED);
    fireEvent.change(screen.getByLabelText(HOUR_BOX), {
      target: { value: "0813" },
    });
    press("Save draft");
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(2));
    await screen.findByText(DRAFT_SAVED);
    expect(screen.getByText(OTHER_HOUR)).toBeTruthy();
    approve();
    expect(await screen.findByText(ONE_NOTE)).toBeTruthy();
    expect(mocks.accept).not.toHaveBeenCalled();
  });

  it.each([
    ["0100", "2027-01-01T00:00:00.000Z"],
    ["3123", "2026-12-31T23:00:00.000Z"],
  ])(
    "approves the draft of %s saved before the new year after it",
    async (typed, iso) => {
      vi.setSystemTime(new Date("2026-12-31T23:50:00Z"));
      const draft = { ...SAVED, observed_at: iso };
      mocks.create.mockImplementation(() => {
        registerHolds(draft);
        return Promise.resolve({ data: draft });
      });
      mocks.accept.mockResolvedValue({ data: { ...draft, state: "accepted" } });
      await keyAir();
      fireEvent.change(screen.getByLabelText(HOUR_BOX), {
        target: { value: typed },
      });
      press("Save draft");
      await screen.findByText(DRAFT_SAVED);
      vi.setSystemTime(new Date("2027-01-01T00:05:00Z"));
      approve();
      await screen.findByText(APPROVED_TEXT);
      const hours = mocks.create.mock.calls.map(
        ([call]) => call.body.observed_at
      );
      expect(new Set(hours)).toEqual(new Set([iso]));
      expect(mocks.correct).not.toHaveBeenCalled();
      expect(mocks.accept).toHaveBeenCalledTimes(1);
      expect(mocks.accept.mock.calls[0]?.[0]).toMatchObject({
        path: { observation_id: draft.id },
      });
    }
  );

  describe("the date of the readings", () => {
    const EARLIER = "2026-12-01T00:00:00.000Z";
    const LATER = "2027-01-01T00:00:00.000Z";
    const idOf = (iso: string) => `obs-${Date.parse(iso)}`;

    /** Every date that was checked or saved. */
    const dates = () => [
      ...mocks.validate.mock.calls.map(([call]) => call.body.observed_at),
      ...mocks.create.mock.calls.map(([call]) => call.body.observed_at),
    ];
    const clock = (iso: string) => vi.setSystemTime(new Date(iso));
    const typeHour = (value: string) =>
      fireEvent.change(screen.getByLabelText(HOUR_BOX), { target: { value } });
    const typeAir = (value: string) =>
      fireEvent.change(screen.getByLabelText(AIR), { target: { value } });

    beforeEach(() => {
      // The register takes an hour from one hour before it (`observation_date.py`).
      mocks.validate.mockImplementation(({ body }) => {
        const early = Date.parse(body.observed_at) > Date.now() + 3_600_000;
        const issue = {
          code: "impossible_date",
          field: "day",
          message: `The observation date ${body.observed_at} is in the future.`,
          severity: "error",
        };
        return Promise.resolve({
          data: { issues: early ? [issue] : [], valid: !early },
        });
      });
      mocks.create.mockImplementation(({ body }) =>
        Promise.resolve({
          data: {
            ...SAVED,
            body: body.body,
            id: idOf(body.observed_at),
            observed_at: body.observed_at,
          },
        })
      );
      mocks.accept.mockImplementation(({ path }) => {
        const saved = mocks.create.mock.calls
          .map(([call]) => call.body)
          .findLast((body) => idOf(body.observed_at) === path.observation_id);
        return Promise.resolve({
          data: {
            ...ACCEPTED,
            body: saved.body,
            id: path.observation_id,
            observed_at: saved.observed_at,
          },
        });
      });
    });

    it.each([
      ["2026-12-31T22:55:00Z", "0100", LATER],
      ["2026-12-30T22:59:00Z", "3100", "2026-12-31T00:00:00.000Z"],
      ["2026-12-15T22:55:00Z", "1600", "2026-12-16T00:00:00.000Z"],
      ["2027-02-28T14:00:00Z", "0100", "2027-03-01T00:00:00.000Z"],
    ])(
      "at %s, %s is the coming hour: refused until an hour before it, then saved by the same press",
      async (typedAt, typed, iso) => {
        clock(typedAt);
        await keyAir();
        typeHour(typed);
        const shown = `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
        expect(screen.getByText(shown)).toBeTruthy();

        press("Save draft");
        expect(await screen.findByText(TOO_EARLY)).toBeTruthy();
        expect(mocks.create).not.toHaveBeenCalled();
        expect(boxValue(AIR)).toBe("284");

        vi.setSystemTime(Date.parse(iso) - 3_600_000);
        press("Save draft");
        await screen.findByText(DRAFT_SAVED);
        expect(screen.queryByText(TOO_EARLY)).toBeNull();
        expect(dates()).toEqual([iso, iso, iso]);
      }
    );

    it.each([
      ["Validate observation", () => screen.findByText(CHECKS_PASSED)],
      ["Save and approve", () => screen.findByText(APPROVED_TEXT)],
      ["Send last obs", () => screen.findByText(SEND_QUEUED)],
    ])(
      "%s too early changes nothing, and works later without typing again",
      async (button, done) => {
        const pressIt = () => {
          press(button);
          if (button === "Send last obs") press("Confirm");
        };
        mocks.publish.mockResolvedValue({ data: QUEUED });
        clock("2026-12-31T22:55:00Z");
        await keyAir();
        typeHour("0100");
        pressIt();
        await screen.findByText(TOO_EARLY);
        await waitFor(() => expect(isDisabled("Send last obs")).toBe(false));
        expect(mocks.create).not.toHaveBeenCalled();
        expect(mocks.accept).not.toHaveBeenCalled();
        expect(mocks.publish).not.toHaveBeenCalled();

        clock("2026-12-31T23:00:00Z");
        pressIt();
        await done();
        expect(screen.queryByText(TOO_EARLY)).toBeNull();
        expect(boxValue(AIR)).toBe("284");
        expect(new Set(dates())).toEqual(new Set([LATER]));
      }
    );

    it.each([
      ["2026-12-15T11:55:00Z", "1512", "2026-12-15T12:05:00Z"],
      ["2026-12-15T23:05:00Z", "1600", "2026-12-16T00:05:00Z"],
      ["2026-12-31T23:05:00Z", "0100", "2027-01-01T00:05:00Z"],
    ])(
      "keeps the coming hour, typed at %s as %s and saved at %s",
      async (typedAt, typed, savedAt) => {
        clock(typedAt);
        await keyAir();
        typeHour(typed);
        clock(savedAt);
        press("Save draft");
        await screen.findByText(DRAFT_SAVED);
        const hour = `${savedAt.slice(0, 13)}:00:00.000Z`;
        expect(dates()).toEqual([hour, hour]);
      }
    );

    it.each([
      ["2026-12-30T22:55:00Z", "3100", "2026-12-31T00:00:00.000Z"],
      ["2026-12-31T22:55:00Z", "0100", LATER],
    ])(
      "starts the coming 00:00 empty with its own day and month at %s",
      async (typedAt, typed, iso) => {
        clock(typedAt);
        await keyAir();
        press("Save draft");
        await screen.findByText(DRAFT_SAVED);
        typeHour(typed);
        expect(screen.getByText(ANY_OTHER_HOUR)).toBeTruthy();

        press("Start 00:00 UTC empty");
        expect(screen.queryByText(ANY_OTHER_HOUR)).toBeNull();
        expect(boxValue(AIR)).toBe("");
        expect(boxValue(HOUR_BOX)).toBe(typed);
        typeAir("279");
        vi.setSystemTime(Date.parse(iso) - 3_600_000);
        press("Save draft");
        await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(2));
        expect(mocks.create.mock.calls[1]?.[0].body.observed_at).toBe(iso);
      }
    );

    it("does not say that readings taken up again are of another hour", async () => {
      clock("2026-12-31T22:55:00Z");
      await keyAir();
      typeHour("0100");
      press("Observation archive");
      press("Continue 00:00 UTC");
      clock("2026-12-31T23:01:00Z");
      press("Save draft");
      await screen.findByText(DRAFT_SAVED);
      expect(screen.queryByText(ANY_OTHER_HOUR)).toBeNull();
      expect(dates()).toEqual([LATER, LATER]);
    });

    // A form that stays open for the whole of December: on its last evening the same day
    // and hour can be typed for January.
    describe("in a form left open for a month", () => {
      const lastEvening = () => clock("2026-12-31T23:05:00Z");
      const typeAgain = () => {
        typeHour("0101");
        typeHour("0100");
      };

      async function keyFirstOfDecember() {
        clock("2026-12-01T00:05:00Z");
        await keyAir();
        expect(boxValue(HOUR_BOX)).toBe("0100");
      }

      it("saves the date that was typed", async () => {
        await keyFirstOfDecember();
        lastEvening();
        press("Save draft");
        await screen.findByText(DRAFT_SAVED);
        expect(dates()).toEqual([EARLIER, EARLIER]);
      });

      it("approves the date that the question about notes was asked for", async () => {
        const note = { code: "c", field: "day", message: "A note" };
        checked([{ ...note, severity: "warning" }]);
        await keyFirstOfDecember();
        approve();
        await screen.findByText(ONE_NOTE);
        lastEvening();
        press("Approve anyway");
        await screen.findByText(APPROVED_TEXT);
        expect(new Set(dates())).toEqual(new Set([EARLIER]));
      });

      it("counts an approval only for the date it was made for", async () => {
        await keyFirstOfDecember();
        approve();
        await screen.findByText(APPROVED_TEXT);
        expect(isDisabled("Email observation")).toBe(false);
        lastEvening();
        typeAgain();
        expect(isDisabled("Email observation")).toBe(true);
        // The other send saves the hour of January first, and sends that one.
        press("Send last obs");
        press("Confirm");
        await waitFor(() => expect(mocks.publish).toHaveBeenCalledTimes(1));
        expect(mocks.publish.mock.calls[0]?.[0].path).toEqual({
          observation_id: idOf(LATER),
        });
      });

      it("closes an email question when the values change, and saves nothing for it", async () => {
        await keyFirstOfDecember();
        approve();
        await screen.findByText(APPROVED_TEXT);
        const saves = mocks.create.mock.calls.length;
        press("Email observation");
        expect(
          screen.getByRole("group", { name: "Confirm send" })
        ).toBeTruthy();
        lastEvening();
        typeAgain();
        expect(
          screen.queryByRole("group", { name: "Confirm send" })
        ).toBeNull();
        expect(mocks.create).toHaveBeenCalledTimes(saves);
        expect(mocks.email).not.toHaveBeenCalled();
      });

      async function askToReplaceTheFirstOfDecember() {
        await keyFirstOfDecember();
        registerHolds({
          ...SAVED,
          actor_name: "Duty observer",
          observed_at: EARLIER,
        });
        press("Save draft");
        await screen.findByText(FIRST_OF_DECEMBER_HELD);
        lastEvening();
      }

      it("replaces the entry of the date that the question names", async () => {
        mocks.correct.mockResolvedValue({
          data: { ...CORRECTION, observed_at: EARLIER },
        });
        await askToReplaceTheFirstOfDecember();
        press(REPLACE);
        await screen.findByText(DRAFT_SAVED);
        expect(mocks.correct).toHaveBeenCalledTimes(1);
        expect(new Set(dates())).toEqual(new Set([EARLIER]));
      });

      it("closes the question about a replacement when the hour is typed again", async () => {
        await askToReplaceTheFirstOfDecember();
        typeAgain();
        expect(screen.queryByText(REPLACE)).toBeNull();
        registerHolds();
        press("Save draft");
        await screen.findByText(DRAFT_SAVED);
        expect(mocks.correct).not.toHaveBeenCalled();
        expect(mocks.create.mock.calls.at(-1)?.[0].body.observed_at).toBe(
          LATER
        );
      });
    });
  });

  it("closes the question about notes at a new save, also when that one fails", async () => {
    const note = { code: "c", field: "day", message: "A note" };
    checked([{ ...note, severity: "warning" }]);
    mocks.create.mockResolvedValueOnce({ error: { detail: "down" } });
    await keyAir();
    approve();
    await screen.findByText(ONE_NOTE);
    press("Save draft");
    await screen.findByText(NOT_STORED);
    expect(screen.queryByText(ONE_NOTE)).toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("says so when the hour changes under saved readings, and asks before approving", async () => {
    await keyAir();
    press("Save draft");
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(OTHER_HOUR)).toBeNull();

    fireEvent.change(screen.getByLabelText(HOUR_BOX), {
      target: { value: "0813" },
    });
    expect(await screen.findByText(OTHER_HOUR)).toBeTruthy();
    approve();
    expect(await screen.findByText(ONE_NOTE)).toBeTruthy();
    expect(mocks.accept).not.toHaveBeenCalled();

    // The note stays when the entry is left and taken up again.
    press("Go back");
    press("Observation archive");
    press("Continue 13:00 UTC");
    expect(screen.getByText(OTHER_HOUR)).toBeTruthy();

    press("Start 13:00 UTC empty");
    expect(boxValue(AIR)).toBe("");
    expect(boxValue(HOUR_BOX)).toBe("0813");
    expect(screen.queryByText(OTHER_HOUR)).toBeNull();
  });
});

const NOT_CERTAIN_SAVED = /not certain that the settings were saved/u;
const AMOUNTS_NOW = /amounts the station has now/u;

it("reads the station's amounts after a save with no answer, before writing again", async () => {
  const amounts = (qfe: number) => ({
    data: {
      pending: [],
      qfe_offset_hpa: qfe,
      qnh_offset_hpa: 0.1,
      sea_level_offset_hpa: 1,
      station_id: "78958",
      total_correction_hpa: 0,
    },
  });
  mocks.settings.mockResolvedValue(amounts(0.3));
  mocks.putSettings.mockRejectedValue(new TypeError("Failed"));
  await openNewObservation();
  const box = () => screen.getByLabelText<HTMLInputElement>("QFE amount (hPa)");
  const save = () =>
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
  await waitFor(() => expect(box().value).toBe("0.3"));
  fireEvent.change(box(), { target: { value: "0.4" } });
  save();
  expect(await screen.findByText(NOT_CERTAIN_SAVED)).toBeTruthy();

  // A colleague's change reached the station in the meantime.
  mocks.settings.mockResolvedValue(amounts(0.6));
  save();
  expect(await screen.findByText(AMOUNTS_NOW)).toBeTruthy();
  expect(box().value).toBe("0.6");
  expect(mocks.putSettings).toHaveBeenCalledTimes(1);
});

it("writes back an amount with two decimals as stored", async () => {
  mocks.settings.mockResolvedValue({
    data: {
      pending: [],
      qfe_offset_hpa: 0.35,
      qnh_offset_hpa: 0.1,
      sea_level_offset_hpa: 1,
      station_id: "78958",
      total_correction_hpa: 0,
    },
  });
  mocks.putSettings.mockReturnValue(new Promise(() => undefined));
  await openNewObservation();
  const box = (name: string) => screen.getByLabelText<HTMLInputElement>(name);
  await waitFor(() => expect(box("QNH amount (hPa)").value).not.toBe(""));
  fireEvent.change(box("QNH amount (hPa)"), { target: { value: "0.2" } });
  fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
  await waitFor(() => expect(mocks.putSettings).toHaveBeenCalled());
  expect(mocks.putSettings.mock.calls[0]?.[0].body).toEqual({
    qfe_offset_hpa: 0.35,
    qnh_offset_hpa: 0.2,
    sea_level_offset_hpa: 1,
    total_correction_hpa: 0,
  });
});

const NOT_DONE = /^Not /u;
/** The answer of the web server when another account is signed in by now. */
const OTHER_ACCOUNT = {
  error: { code: "account_changed", detail: "Not saved" },
  response: { status: 412 },
};

it.each(["Save draft", "Save and approve"])(
  "%s writes nothing and keeps what was typed when somebody else is signed in",
  async (name) => {
    await openEntryForm();
    editAirTemperature();
    const typed = entryBoxes().map((box) => box.value);
    mocks.validate.mockResolvedValue(OTHER_ACCOUNT);

    clickButton(name);

    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toMatch(NOT_DONE)
    );
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.correct).not.toHaveBeenCalled();
    expect(mocks.accept).not.toHaveBeenCalled();
    expect(entryBoxes().map((box) => box.value)).toEqual(typed);

    // The person of the page signs in again elsewhere: the same button works.
    checked([]);
    mocks.create.mockResolvedValue({ data: SAVED });
    mocks.accept.mockResolvedValue({ data: ACCEPTED });
    clickButton(name);
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
  }
);

it("corrects nothing when somebody else signs in between the look and the save", async () => {
  await openEntryForm();
  editAirTemperature();
  checked([]);
  mocks.create.mockResolvedValue(OTHER_ACCOUNT);

  clickButton("Save draft");

  await screen.findByText("Draft could not be saved.", { exact: false });
  expect(mocks.correct).not.toHaveBeenCalled();
});

it("says that the draft is saved and not approved when somebody else signs in between the two", async () => {
  checked([]);
  mocks.create.mockResolvedValue({ data: SAVED });
  mocks.accept.mockResolvedValue(OTHER_ACCOUNT);
  await openEntryForm();

  approve();

  await screen.findByText(
    "Saved as a draft, but not approved: another person",
    {
      exact: false,
    }
  );
});

it("gives the next account a form of its own", async () => {
  checked([]);
  registerHolds();
  const page = render(<ERegister keepsTyped={false} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "New observation" })
  );
  editAirTemperature();
  const me = mocks.user;
  mocks.user = { email: "ben@test", full_name: "Ben Baptiste", id: "user-ben" };
  try {
    page.rerender(<ERegister keepsTyped={false} />);
    await screen.findByRole("button", { name: "New observation" });
    expect(screen.queryByText("is not saved", { exact: false })).toBeNull();
  } finally {
    mocks.user = me;
  }
});

const TYPED_OFFER =
  /You typed the observation of 2026-11-08 12:00 UTC on this computer.*last changed at 2026-11-08 12:10 UTC/u;
const DID_YOU = /Did you type it/u;
const ELSEWHERE = /Another account is signed in now/u;
const WHO_TYPED = /cannot tell who typed all of this/u;
const NO_LONGER_KEPT = /That entry is no longer kept here/u;
const CHANGED_ELSEWHERE = /That entry was changed in another tab/u;
const CANNOT_BE_SHOWN = /cannot be shown now/u;
const NOTHING_WAS_DONE = /Nothing was done: we could not check/u;
const CONTINUE_NOON = "Continue 12:00 UTC";
const KEPT_HERE =
  /is kept in this browser for Test Observer, who opened this page/u;
const NOT_KEPT_HERE = /This computer cannot keep what you type/u;

const HELD_WITH_OTHERS =
  "The register already has an approved entry for this hour. Compare it with yours before you continue.";
const REJECTED_FOR_HOUR =
  "An entry for this hour was rejected. Ask why before you continue: it may be this one.";

describe("what was typed and not saved", () => {
  beforeEach(() => {
    checked([]);
    mocks.create.mockResolvedValue({ data: SAVED });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Somebody comes back to the tab, and the page has its answer. */
  async function comeBack() {
    fireEvent.focus(window);
    await act(async () => undefined);
  }

  /** The page asks who is signed in before it does what an offer says. */
  async function pressOffer(name: string) {
    press(name);
    await act(async () => undefined);
  }

  async function type(value = "284") {
    await openEntryForm();
    fireEvent.change(screen.getByLabelText(AIR), { target: { value } });
  }

  /** A closed tab or a reload: nothing of the page is left but the browser's storage. */
  async function openAgain(
    at = "2026-11-08T12:40:00Z",
    observations: object[] = []
  ) {
    cleanup();
    vi.setSystemTime(new Date(at));
    mocks.list.mockResolvedValue({ data: { observations } });
    render(<ERegister keepsTyped />);
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());
  }

  it("comes back after a reload with its hour and the time it was typed, and saves nothing by itself", async () => {
    await type();
    expect(screen.getByText(KEPT_HERE)).toBeTruthy();
    await openAgain("2026-11-08T13:20:00Z");

    expect(screen.getByText(TYPED_OFFER)).toBeTruthy();
    await pressOffer(CONTINUE_NOON);
    expect(boxValue(AIR)).toBe("284");
    expect(boxValue(HOUR_BOX)).toBe("0812");
    expect(screen.queryByText(ANY_OTHER_HOUR)).toBeNull();
    for (const call of [mocks.validate, mocks.create, mocks.accept]) {
      expect(call).not.toHaveBeenCalled();
    }

    press("Save draft");
    await screen.findByText(DRAFT_SAVED);
    expect(mocks.create.mock.calls[0]?.[0].body).toMatchObject({
      body: { air_temp: "284" },
      observed_at: "2026-11-08T12:00:00.000Z",
    });
    await openAgain();
    expect(screen.queryByRole("button", { name: CONTINUE_NOON })).toBeNull();
  });

  it("keeps the time it was typed when it is only opened again", async () => {
    await type();
    await openAgain("2026-11-08T20:00:00Z");
    await pressOffer(CONTINUE_NOON);
    await openAgain("2026-11-09T12:09:00Z");
    expect(screen.getByText(TYPED_OFFER)).toBeTruthy();
    await openAgain("2026-11-09T12:11:00Z");
    expect(screen.queryByRole("button", { name: CONTINUE_NOON })).toBeNull();
    expect(localStorage).toHaveLength(0);
  });

  it("keeps the month of the day that was typed over the end of a month", async () => {
    vi.setSystemTime(new Date("2026-11-30T23:58:00Z"));
    await type();
    await openAgain("2026-12-01T00:30:00Z");
    await pressOffer("Continue 23:00 UTC");
    press("Save draft");
    await screen.findByText(DRAFT_SAVED);
    expect(mocks.create.mock.calls[0]?.[0].body.observed_at).toBe(
      "2026-11-30T23:00:00.000Z"
    );
  });

  it("waits for its own account when a save was refused because somebody else is signed in", async () => {
    await type();
    mocks.validate.mockResolvedValue(OTHER_ACCOUNT);
    press("Save draft");
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toMatch(NOT_DONE)
    );
    expect(screen.getByText(KEPT_HERE)).toBeTruthy();

    mocks.user = { ...ME, id: "user-next" };
    await openAgain();
    expect(screen.queryByRole("button", { name: CONTINUE_NOON })).toBeNull();

    mocks.user = ME;
    checked([]);
    await openAgain();
    await pressOffer(CONTINUE_NOON);
    expect(boxValue(AIR)).toBe("284");
    press("Save draft");
    await screen.findByText(DRAFT_SAVED);
    expect(mocks.create).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(localStorage).toHaveLength(0));
  });

  it("asks who typed it when the page had no answer who was signed in", async () => {
    await openEntryForm();
    mocks.whoIsSignedIn.mockRejectedValue(new Error("network"));
    await comeBack();
    fireEvent.change(screen.getByLabelText(AIR), { target: { value: "284" } });
    signedIn(ME.id);
    await comeBack();
    await openAgain();
    expect(screen.queryByText(TYPED_OFFER)).toBeNull();
    expect(screen.queryByRole("button", { name: CONTINUE_NOON })).toBeNull();
    expect(screen.getByText(DID_YOU)).toBeTruthy();

    await pressOffer("I typed it, continue 12:00 UTC");
    expect(boxValue(AIR)).toBe("284");
    await openAgain();
    expect(screen.getByText(TYPED_OFFER)).toBeTruthy();
  });

  it("lets an entry that somebody else typed be removed", async () => {
    await openEntryForm();
    mocks.whoIsSignedIn.mockRejectedValue(new Error("network"));
    await comeBack();
    fireEvent.change(screen.getByLabelText(AIR), { target: { value: "284" } });
    await openAgain();
    // Without an answer it could be anybody who presses.
    await pressOffer("Remove it");
    expect(screen.getByText(NOTHING_WAS_DONE)).toBeTruthy();
    expect(localStorage).toHaveLength(1);

    signedIn(ME.id);
    await pressOffer("Remove it");
    expect(screen.queryByText(NOTHING_WAS_DONE)).toBeNull();
    expect(localStorage).toHaveLength(0);
  });

  it.each([
    ["Continue", CONTINUE_NOON],
    ["Remove", "Remove what I typed"],
  ])(
    "opens and removes nothing for another person who came without a sign: %s",
    async (_, button) => {
      await type();
      await openAgain();
      signedIn("user-next");
      await pressOffer(button);
      expect(screen.queryByLabelText(AIR)).toBeNull();
      expect(screen.queryByRole("button", { name: button })).toBeNull();
      expect(localStorage).toHaveLength(1);
      expect(JSON.stringify({ ...localStorage })).toContain("284");
    }
  );

  it("does not put an offer over a form that was started while it asked", async () => {
    await type();
    await openAgain();
    let answer: (value: object) => void = () => undefined;
    mocks.whoIsSignedIn.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      })
    );
    press(CONTINUE_NOON);
    expect(isDisabled(CONTINUE_NOON)).toBe(true);
    press("New observation");
    await act(async () => answer({ data: { id: ME.id } }));
    expect(boxValue(AIR)).toBe("");
    expect(localStorage).toHaveLength(1);
  });

  it("keeps nothing of what another person types in the page, also when it is never saved", async () => {
    await openEntryForm();
    signedIn("user-next");
    await comeBack();
    fireEvent.change(screen.getByLabelText(AIR), { target: { value: "284" } });
    expect(screen.getByText(ELSEWHERE)).toBeTruthy();
    expect(mocks.waits).toHaveBeenLastCalledWith(true);
    expect(screen.queryByText(KEPT_HERE)).toBeNull();
    expect(localStorage).toHaveLength(0);
  });

  it("leaves the copy of its own person as it was when another one types over it", async () => {
    await type();
    signedIn("user-next");
    await comeBack();
    fireEvent.change(screen.getByLabelText(AIR), { target: { value: "310" } });
    press("Observation archive");
    press("Remove it and start empty");
    signedIn(ME.id);
    await openAgain();
    expect(screen.getByText(TYPED_OFFER)).toBeTruthy();
    await pressOffer(CONTINUE_NOON);
    expect(boxValue(AIR)).toBe("284");
  });

  it("leaves the offered copy of its own person when another one empties a form that could not be kept", async () => {
    await type();
    const before = { ...localStorage };
    await openAgain();
    const full = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("full");
      });
    await pressOffer(CONTINUE_NOON);
    signedIn("user-next");
    await comeBack();
    fireEvent.change(screen.getByLabelText(AIR), { target: { value: "310" } });
    press("Observation archive");
    press("Remove it and start empty");
    full.mockRestore();
    expect({ ...localStorage }).toEqual(before);
  });

  it("asks who typed it when its own person comes back to a form that another one changed", async () => {
    await type();
    signedIn("user-next");
    await comeBack();
    fireEvent.change(screen.getByLabelText(AIR), { target: { value: "310" } });
    signedIn(ME.id);
    await comeBack();
    expect(screen.getByText(WHO_TYPED)).toBeTruthy();
    expect(screen.queryByText(ELSEWHERE)).toBeNull();
    await openAgain();
    expect(screen.getByText(DID_YOU)).toBeTruthy();
    // What its own person typed before is still there, beside it.
    await pressOffer(CONTINUE_NOON);
    expect(boxValue(AIR)).toBe("284");
  });

  it("keeps the copy when another person empties the form", async () => {
    await type();
    signedIn("user-next");
    await comeBack();
    fireEvent.change(screen.getByLabelText(AIR), { target: { value: "" } });
    signedIn(ME.id);
    await comeBack();
    await openAgain();
    expect(screen.getByText(TYPED_OFFER)).toBeTruthy();
  });

  const NO_ANSWER = [
    ["is missing", () => Promise.reject(new Error("network"))],
    ["is slow", () => new Promise(() => undefined)],
  ] as const;

  it.each(NO_ANSWER)(
    "keeps the copy of before beside what is typed while the answer %s",
    async (_, answer) => {
      await type();
      mocks.whoIsSignedIn.mockImplementation(answer);
      await comeBack();
      fireEvent.change(screen.getByLabelText(AIR), {
        target: { value: "310" },
      });
      signedIn(ME.id);
      await openAgain();
      expect(screen.getByText(DID_YOU)).toBeTruthy();
      expect(screen.getByText(TYPED_OFFER)).toBeTruthy();
      await pressOffer(CONTINUE_NOON);
      expect(boxValue(AIR)).toBe("284");
    }
  );

  it.each(NO_ANSWER)(
    "keeps the copy of before when the form is emptied while the answer %s",
    async (_, answer) => {
      await type();
      mocks.whoIsSignedIn.mockImplementation(answer);
      await comeBack();
      press("Observation archive");
      press("Remove it and start empty");
      signedIn(ME.id);
      await openAgain();
      expect(screen.getByText(TYPED_OFFER)).toBeTruthy();
      await pressOffer(CONTINUE_NOON);
      mocks.whoIsSignedIn.mockImplementation(answer);
      await comeBack();
      fireEvent.change(screen.getByLabelText(AIR), { target: { value: "" } });
      signedIn(ME.id);
      await openAgain();
      expect(screen.getByText(TYPED_OFFER)).toBeTruthy();
    }
  );

  it.each(NO_ANSWER)(
    "keeps what its person typed after an earlier doubt, while a later answer %s",
    async (_, answer) => {
      await openEntryForm();
      const change = (value: string) =>
        fireEvent.change(screen.getByLabelText(AIR), { target: { value } });
      mocks.whoIsSignedIn.mockRejectedValueOnce(new Error("network"));
      await comeBack();
      change("2");
      await comeBack();
      change("284");

      mocks.whoIsSignedIn.mockImplementation(answer);
      await comeBack();
      change("310");
      change("");
      press("Observation archive");
      signedIn(ME.id);
      await openAgain();
      await pressOffer("I typed it, continue 12:00 UTC");
      expect(boxValue(AIR)).toBe("284");
    }
  );

  it("keeps what its person typed when another one leaves the form", async () => {
    await openEntryForm();
    mocks.whoIsSignedIn.mockRejectedValueOnce(new Error("network"));
    await comeBack();
    fireEvent.change(screen.getByLabelText(AIR), { target: { value: "284" } });
    signedIn("user-next");
    await comeBack();
    press("Observation archive");
    press("Remove it and start empty");
    signedIn(ME.id);
    await openAgain();
    expect(screen.getByText(DID_YOU)).toBeTruthy();
  });

  it("goes on offering the first copy when later ones add to it, and another hour after a save", async () => {
    await openEntryForm();
    mocks.whoIsSignedIn.mockRejectedValue(new Error("network"));
    await comeBack();
    fireEvent.change(screen.getByLabelText(AIR), { target: { value: "284" } });
    await comeBack();
    fireEvent.change(screen.getByLabelText(HOUR_BOX), {
      target: { value: "0811" },
    });
    await comeBack();
    fireEvent.change(screen.getByLabelText(AIR), { target: { value: "290" } });
    press("Save draft");
    await screen.findByText(DRAFT_SAVED);
    signedIn(ME.id);
    await openAgain();
    await pressOffer("I typed it, continue 12:00 UTC");
    expect(boxValue(AIR)).toBe("284");
  });

  it("does not collect a copy for each time somebody comes back", async () => {
    await openEntryForm();
    mocks.whoIsSignedIn.mockRejectedValue(new Error("network"));
    const boxes = screen.getAllByRole<HTMLInputElement>("textbox");
    for (const box of boxes.slice(4, 9)) {
      await comeBack();
      fireEvent.change(box, { target: { value: "1" } });
    }
    expect(localStorage.length).toBeLessThanOrEqual(3);
  });

  it("has one copy again when the answer or the register settles it", async () => {
    await type();
    let answer: (value: object) => void = () => undefined;
    mocks.whoIsSignedIn.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      })
    );
    await comeBack();
    fireEvent.change(screen.getByLabelText(AIR), { target: { value: "290" } });
    expect(localStorage).toHaveLength(2);
    await act(async () => answer({ data: { id: ME.id } }));
    expect(localStorage).toHaveLength(1);

    mocks.whoIsSignedIn.mockRejectedValue(new Error("network"));
    await comeBack();
    fireEvent.change(screen.getByLabelText(AIR), { target: { value: "291" } });
    expect(localStorage).toHaveLength(2);
    press("Save draft");
    await screen.findByText(DRAFT_SAVED);
    await waitFor(() => expect(localStorage).toHaveLength(0));
  });

  it("does not take the word of somebody whose account it does not know", async () => {
    await openEntryForm();
    mocks.whoIsSignedIn.mockRejectedValue(new Error("network"));
    await comeBack();
    fireEvent.change(screen.getByLabelText(AIR), { target: { value: "284" } });
    await openAgain();
    await pressOffer("I typed it, continue 12:00 UTC");
    expect(screen.getByText(NOTHING_WAS_DONE)).toBeTruthy();
    expect(screen.queryByLabelText(AIR)).toBeNull();
    signedIn(ME.id);
    await openAgain();
    expect(screen.getByText(DID_YOU)).toBeTruthy();
  });

  it("does not count a later answer for what was typed before it", async () => {
    await openEntryForm();
    mocks.whoIsSignedIn.mockReturnValue(new Promise(() => undefined));
    await comeBack();
    fireEvent.change(screen.getByLabelText(AIR), { target: { value: "284" } });
    signedIn(ME.id);
    await comeBack();
    await openAgain();
    expect(screen.getByText(DID_YOU)).toBeTruthy();
  });

  it("asks who typed it when only the refusal tells that somebody else is signed in", async () => {
    mocks.list.mockResolvedValue({ data: { observations: [] } });
    const page = render(<ERegister keepsTyped />);
    await screen.findByText("No saved observations yet");
    press("New observation");
    fireEvent.change(screen.getByLabelText(AIR), { target: { value: "284" } });
    signedIn("user-next");
    mocks.change = {};
    await act(async () => page.rerender(<ERegister keepsTyped />));
    expect(screen.getByText(ELSEWHERE)).toBeTruthy();
    signedIn(ME.id);
    mocks.change = null;
    await openAgain();
    expect(screen.getByText(DID_YOU)).toBeTruthy();
  });

  it("counts what is typed while it asks by the answer", async () => {
    await openEntryForm();
    let answer: (value: object) => void = () => undefined;
    mocks.whoIsSignedIn.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      })
    );
    await comeBack();
    fireEvent.change(screen.getByLabelText(AIR), { target: { value: "284" } });
    const mine = () => JSON.parse(Object.values({ ...localStorage })[0]).mine;
    expect(mine()).toBe(false);
    await act(async () => answer({ data: { id: ME.id } }));
    expect(mine()).toBe(true);
  });

  it("keeps the readings when only the answer who typed them cannot be written", async () => {
    await openEntryForm();
    let answer: (value: object) => void = () => undefined;
    mocks.whoIsSignedIn.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      })
    );
    await comeBack();
    fireEvent.change(screen.getByLabelText(AIR), { target: { value: "284" } });
    const before = { ...localStorage };
    expect(Object.values(before)[0]).toContain('"284"');
    // The archive has no place to say that the computer cannot keep it.
    press("Observation archive");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("full");
    });
    await act(async () => answer({ data: { id: ME.id } }));
    expect({ ...localStorage }).toEqual(before);
    await openAgain();
    expect(screen.getByText(DID_YOU)).toBeTruthy();
  });

  it("keeps no copy that calls them this person's own once that is doubtful", async () => {
    mocks.list.mockResolvedValue({ data: { observations: [] } });
    const page = render(<ERegister keepsTyped />);
    await screen.findByText("No saved observations yet");
    press("New observation");
    fireEvent.change(screen.getByLabelText(AIR), { target: { value: "284" } });
    expect(Object.values({ ...localStorage })[0]).toContain('"mine":true');
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("full");
    });
    mocks.change = {};
    await act(async () => page.rerender(<ERegister keepsTyped />));
    expect(localStorage).toHaveLength(0);
    expect(screen.getByText(NOT_KEPT_HERE)).toBeTruthy();
  });

  it("does not say that it is kept once another tab removed the copy", async () => {
    await type();
    localStorage.clear();
    act(() => {
      window.dispatchEvent(new StorageEvent("storage"));
    });
    expect(screen.queryByText(KEPT_HERE)).toBeNull();
    fireEvent.change(screen.getByLabelText(AIR), { target: { value: "290" } });
    expect(screen.getByText(KEPT_HERE)).toBeTruthy();
  });

  it("is never shown to another account, and is still there for its own", async () => {
    await type();
    mocks.user = { ...ME, id: "user-next" };
    await openAgain();
    expect(screen.queryByRole("button", { name: CONTINUE_NOON })).toBeNull();
    press("New observation");
    expect(boxValue(AIR)).toBe("");
    mocks.user = ME;
    await openAgain();
    expect(screen.getByRole("button", { name: CONTINUE_NOON })).toBeTruthy();
  });

  it("stays when the save does not reach the register", async () => {
    await type();
    mocks.create.mockRejectedValue(new Error("network"));
    press("Save draft");
    await screen.findByText(NOT_STORED);
    await openAgain();
    expect(screen.getByRole("button", { name: CONTINUE_NOON })).toBeTruthy();
  });

  it("asks before it replaces an hour that was approved meanwhile", async () => {
    await type();
    await openAgain();
    registerHolds({ ...ACCEPTED, actor_id: "user-next", body: { a: "1" } });
    await pressOffer(CONTINUE_NOON);
    approve();
    expect(await screen.findByText(THEIRS_APPROVED)).toBeTruthy();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.correct).not.toHaveBeenCalled();
  });

  it("goes when the save had reached the register after all, and does not come back after a correction", async () => {
    await type();
    mocks.create.mockRejectedValue(new Error("network"));
    press("Save draft");
    await screen.findByText(NOT_STORED);
    const body = mocks.create.mock.calls[0]?.[0].body.body;
    await openAgain(undefined, [{ ...SAVED, body }]);
    expect(screen.queryByRole("button", { name: CONTINUE_NOON })).toBeNull();
    await waitFor(() => expect(localStorage).toHaveLength(0));

    await openAgain(undefined, [{ ...ACCEPTED, body: { air_temp: "291" } }]);
    expect(screen.queryByRole("button", { name: CONTINUE_NOON })).toBeNull();
  });

  it.each([
    [
      "the register holds other values by now",
      (body: object) => ({
        data: {
          observations: [{ ...SAVED, body: { ...body, air_temp: "291" } }],
        },
      }),
    ],
    [
      "the register does not answer",
      () => ({ data: undefined, error: { detail: "off" } }),
    ],
  ])("leaves the copy when the list has its values but %s", async (_, now) => {
    await type();
    const body = {
      ...JSON.parse(Object.values({ ...localStorage })[0] ?? "").values,
    };
    cleanup();
    mocks.list.mockImplementation(async ({ query }) =>
      query.observed_at
        ? now(body)
        : { data: { observations: [{ ...SAVED, body }] } }
    );
    render(<ERegister keepsTyped />);
    await waitFor(() =>
      expect(
        mocks.list.mock.calls.some(([{ query }]) => query.observed_at)
      ).toBe(true)
    );
    await act(async () => undefined);
    expect(localStorage).toHaveLength(1);
  });

  it("offers the copy when the register holds other values than its list", async () => {
    await type();
    const body = {
      ...JSON.parse(Object.values({ ...localStorage })[0] ?? "").values,
    };
    cleanup();
    mocks.list.mockImplementation(async ({ query }) => ({
      data: {
        observations: [
          {
            ...SAVED,
            body: query.observed_at ? { ...body, air_temp: "291" } : body,
          },
        ],
      },
    }));
    render(<ERegister keepsTyped />);
    // Until the list is read the offer is there anyway.
    await waitFor(() =>
      expect(
        mocks.list.mock.calls.some(([{ query }]) => query.observed_at)
      ).toBe(true)
    );
    await screen.findByRole("button", { name: CONTINUE_NOON });
    await pressOffer(CONTINUE_NOON);
    expect(boxValue(AIR)).toBe("284");
  });

  it("goes on offering a copy that another tab changed while the register was asked", async () => {
    await type();
    const [name = ""] = Object.keys(localStorage);
    const copy = JSON.parse(localStorage.getItem(name) ?? "");
    const held = {
      data: { observations: [{ ...SAVED, body: { ...copy.values } }] },
    };
    cleanup();
    let answer: (value: object) => void = () => undefined;
    mocks.list.mockImplementation(({ query }) =>
      query.observed_at
        ? new Promise((resolve) => {
            answer = resolve;
          })
        : Promise.resolve(held)
    );
    render(<ERegister keepsTyped />);
    await waitFor(() =>
      expect(
        mocks.list.mock.calls.some(([{ query }]) => query.observed_at)
      ).toBe(true)
    );
    expect(screen.queryByRole("button", { name: CONTINUE_NOON })).toBeNull();

    localStorage.setItem(
      name,
      JSON.stringify({
        ...copy,
        lastTyped: "2026-11-08T12:11:00.000Z",
        values: { ...copy.values, air_temp: "290" },
      })
    );
    act(() => {
      window.dispatchEvent(new StorageEvent("storage"));
    });
    expect(screen.getByRole("button", { name: CONTINUE_NOON })).toBeTruthy();
    await act(async () => answer(held));

    expect(screen.getByRole("button", { name: CONTINUE_NOON })).toBeTruthy();
    expect(localStorage).toHaveLength(1);
  });

  it("says that an entry for the hour was rejected", async () => {
    await type();
    await openAgain(undefined, [{ ...SAVED, state: "rejected" }]);
    expect(screen.getByRole("button", { name: CONTINUE_NOON })).toBeTruthy();
    expect(screen.getByText(REJECTED_FOR_HOUR)).toBeTruthy();
  });

  it("says that the register has another entry for the hour", async () => {
    await type();
    await openAgain(undefined, [{ ...ACCEPTED, body: { air_temp: "291" } }]);
    expect(screen.getByRole("button", { name: CONTINUE_NOON })).toBeTruthy();
    expect(screen.getByText(HELD_WITH_OTHERS)).toBeTruthy();
  });

  it("leaves a tab that still has it open a copy of its own", async () => {
    await type();
    const [name = ""] = Object.keys(localStorage);
    const first = localStorage.getItem(name) ?? "";
    await openAgain();
    await pressOffer(CONTINUE_NOON);
    // The other tab goes on typing under the name it had.
    localStorage.setItem(name, first.replace('"284"', '"290"'));
    press("Save draft");
    await screen.findByText(DRAFT_SAVED);
    await waitFor(() => expect(Object.keys(localStorage)).toEqual([name]));
  });

  it("passes nothing to another account that comes without a new page", async () => {
    await openEntryForm();
    cleanup();
    mocks.list.mockResolvedValue({ data: { observations: [] } });
    const page = render(<ERegister keepsTyped />);
    await screen.findByText("No saved observations yet");
    press("New observation");
    fireEvent.change(screen.getByLabelText(AIR), { target: { value: "284" } });
    mocks.user = { ...ME, id: "user-next" };
    page.rerender(<ERegister keepsTyped />);
    await screen.findByText("No saved observations yet");
    expect(screen.queryByRole("button", { name: CONTINUE_NOON })).toBeNull();
    expect(
      Object.keys(localStorage).filter((key) => key.includes("user-next"))
    ).toEqual([]);
  });

  it("goes when the observer removes it, from the offer or from the form", async () => {
    await type();
    await openAgain();
    await pressOffer("Remove what I typed");
    expect(screen.queryByRole("button", { name: CONTINUE_NOON })).toBeNull();
    expect(localStorage).toHaveLength(0);

    press("New observation");
    fireEvent.change(screen.getByLabelText(AIR), { target: { value: "290" } });
    press("Observation archive");
    press("Remove it and start empty");
    expect(localStorage).toHaveLength(0);
  });

  it("does not open an entry that another tab saved meanwhile", async () => {
    await type();
    await openAgain();
    localStorage.clear();
    await pressOffer(CONTINUE_NOON);
    expect(screen.getByText(NO_LONGER_KEPT)).toBeTruthy();
    expect(screen.queryByLabelText(AIR)).toBeNull();
    expect(screen.queryByRole("button", { name: CONTINUE_NOON })).toBeNull();
  });

  it("removes nothing that another tab typed while it was asked who is signed in", async () => {
    await type();
    const [name = ""] = Object.keys(localStorage);
    const copy = JSON.parse(localStorage.getItem(name) ?? "");
    await openAgain();
    let answer: (value: object) => void = () => undefined;
    mocks.whoIsSignedIn.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      })
    );
    press("Remove what I typed");
    localStorage.setItem(
      name,
      JSON.stringify({
        ...copy,
        lastTyped: "2026-11-08T12:11:00.000Z",
        values: { ...copy.values, air_temp: "290" },
      })
    );
    await act(async () => answer({ data: { id: ME.id } }));
    expect(localStorage.getItem(name)).toContain('"290"');
  });

  it("does not open what another tab changed while it was asked who is signed in", async () => {
    await type();
    const [name = ""] = Object.keys(localStorage);
    const copy = JSON.parse(localStorage.getItem(name) ?? "");
    await openAgain();
    let answer: (value: object) => void = () => undefined;
    mocks.whoIsSignedIn.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      })
    );
    press(CONTINUE_NOON);
    localStorage.setItem(
      name,
      JSON.stringify({
        ...copy,
        lastTyped: "2026-11-08T12:11:00.000Z",
        values: { ...copy.values, air_temp: "290" },
      })
    );
    await act(async () => answer({ data: { id: ME.id } }));
    expect(screen.queryByLabelText(AIR)).toBeNull();
    expect(screen.getByText(CHANGED_ELSEWHERE)).toBeTruthy();

    await pressOffer(CONTINUE_NOON);
    expect(boxValue(AIR)).toBe("290");
  });

  it("does nothing on an answer that a newer question has overtaken", async () => {
    await type();
    await openAgain();
    let answer: (value: object) => void = () => undefined;
    mocks.whoIsSignedIn.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      })
    );
    press("Remove what I typed");
    signedIn("user-next");
    await comeBack();
    await act(async () => answer({ data: { id: ME.id } }));
    expect(localStorage).toHaveLength(1);
  });

  it("does not keep it again when another tab took it while somebody else was signed in", async () => {
    await type();
    signedIn("user-next");
    await comeBack();
    localStorage.clear();
    act(() => {
      window.dispatchEvent(new StorageEvent("storage"));
    });
    signedIn(ME.id);
    await comeBack();
    expect(localStorage).toHaveLength(0);
  });

  it("does not keep a form again that another tab took, until somebody types", async () => {
    await openEntryForm();
    let answer: (value: object) => void = () => undefined;
    mocks.whoIsSignedIn.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      })
    );
    await comeBack();
    fireEvent.change(screen.getByLabelText(AIR), { target: { value: "284" } });
    expect(localStorage).toHaveLength(1);
    localStorage.clear();
    act(() => {
      window.dispatchEvent(new StorageEvent("storage"));
    });
    await act(async () => answer({ data: { id: ME.id } }));
    expect(localStorage).toHaveLength(0);

    fireEvent.change(screen.getByLabelText(AIR), { target: { value: "290" } });
    expect(Object.values({ ...localStorage })[0]).toContain('"290"');
  });

  it("keeps the offered copy until the form that goes on with it is kept", async () => {
    await type();
    const before = { ...localStorage };
    await openAgain();
    const full = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("full");
      });
    await pressOffer(CONTINUE_NOON);
    expect(boxValue(AIR)).toBe("284");
    expect(screen.getByText(NOT_KEPT_HERE)).toBeTruthy();
    expect({ ...localStorage }).toEqual(before);

    full.mockRestore();
    fireEvent.change(screen.getByLabelText(AIR), { target: { value: "290" } });
    expect(localStorage).toHaveLength(1);
    expect(Object.values({ ...localStorage })[0]).toContain('"290"');
  });

  it("passes over a damaged copy and removes it", async () => {
    localStorage.setItem("eregister-typed:user-me:x", "{not json");
    await openAgain();
    expect(localStorage).toHaveLength(0);
  });

  it("says so when the computer cannot keep it", async () => {
    await type();
    expect(localStorage).toHaveLength(1);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("full");
    });
    fireEvent.change(screen.getByLabelText(AIR), { target: { value: "290" } });
    // The older values would come back as if they were the last ones.
    expect(localStorage).toHaveLength(0);
    expect(screen.getByText(NOT_KEPT_HERE)).toBeTruthy();
    expect(screen.queryByText(KEPT_HERE)).toBeNull();
  });

  it("keeps and offers nothing while the switch is off, but loses nothing either", async () => {
    await type();
    cleanup();
    mocks.list.mockResolvedValue({ data: { observations: [] } });
    mocks.whoIsSignedIn.mockClear();
    render(<ERegister keepsTyped={false} />);
    await screen.findByText("No saved observations yet");
    expect(screen.queryByRole("button", { name: CONTINUE_NOON })).toBeNull();
    expect(screen.getByText(CANNOT_BE_SHOWN)).toBeTruthy();
    expect(mocks.whoIsSignedIn).not.toHaveBeenCalled();
    press("New observation");
    fireEvent.change(screen.getByLabelText(AIR), { target: { value: "290" } });
    expect(screen.queryByText(KEPT_HERE)).toBeNull();
    expect(localStorage).toHaveLength(1);
    await openAgain();
    await pressOffer(CONTINUE_NOON);
    expect(boxValue(AIR)).toBe("284");
  });

  it("keeps the copy when the switch goes off under an open form", async () => {
    mocks.list.mockResolvedValue({ data: { observations: [] } });
    const page = render(<ERegister keepsTyped />);
    await screen.findByText("No saved observations yet");
    press("New observation");
    fireEvent.change(screen.getByLabelText(AIR), { target: { value: "284" } });
    page.rerender(<ERegister keepsTyped={false} />);
    expect(localStorage).toHaveLength(1);
    expect(screen.queryByText(KEPT_HERE)).toBeNull();
  });
});

const NOT_USED = /so it was not used/u;
const NO_VISIBILITY = /Visibility missing/u;
const CONTINUE = /^Continue \d\d:00 UTC$/u;
const CONTINUE_OR_NEW = /^(?:Continue \d\d:00 UTC|New observation)$/u;
const SIGN_OF_AIR = /^Ind\. & Sign \(1Sn\)/u;
const ONE_DIGIT = /takes one digit, 0 to 4/u;
const LEFT = /changed or left during the check/u;
const DRAFT_NOT_SAVED = /Draft could not be saved/u;

describe("what was put into a box and not used", () => {
  const AIR = "Air Temperature (TTT)";
  const RAIN = "6-Group Indicator (iR)";
  const box = (label: string) =>
    screen.getByLabelText(label) as HTMLInputElement;
  const key = (label: string, value: string) =>
    fireEvent.change(box(label), { target: { value } });
  /** The whole reading is selected; the pasted one does not fit. */
  function pasteTooLong(text = "02841") {
    box(AIR).setSelectionRange(0, box(AIR).value.length);
    const clipboardData = { getData: () => text };
    expect(fireEvent.paste(box(AIR), { clipboardData })).toBe(false);
  }
  const nothingWritten = () => {
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.correct).not.toHaveBeenCalled();
    expect(mocks.accept).not.toHaveBeenCalled();
  };

  beforeEach(() => {
    checked([]);
    mocks.create.mockResolvedValue({ data: SAVED });
    mocks.accept.mockResolvedValue({ data: ACCEPTED });
  });

  it("asks before it approves the reading that is still in the box", async () => {
    await openEntryForm();
    key(AIR, "284");
    pasteTooLong();
    approve();
    const question = await screen.findByRole("alertdialog");
    expect(question.textContent).toMatch(ONE_NOTE);
    expect(screen.getByText(NOT_USED)).toBeTruthy();
    nothingWritten();
    clickButton("Approve anyway");
    await waitFor(() => expect(screen.getByText(APPROVED_TEXT)).toBeTruthy());
    expect(mocks.create.mock.calls[0]?.[0].body.body.air_temp).toBe("284");
  });

  it("stays in the list after a check and a save, until the box is changed", async () => {
    await openEntryForm();
    key(AIR, "284");
    pasteTooLong();
    clickButton("Validate observation");
    await screen.findByText(CHECKS_PASSED);
    expect(screen.getByText(NOT_USED)).toBeTruthy();
    clickButton("Save draft");
    await screen.findByText(DRAFT_SAVED);
    expect(screen.getByText(NOT_USED)).toBeTruthy();
    key(RAIN, "3");
    expect(screen.getByText(NOT_USED)).toBeTruthy();
    key(AIR, "285");
    expect(screen.queryByText(NOT_USED)).toBeNull();
    registerHoldsAsSaved(SAVED);
    approve();
    await waitFor(() => expect(screen.getByText(APPROVED_TEXT)).toBeTruthy());
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("stays beside the errors when the register refuses the values", async () => {
    checked(
      [
        {
          code: "required",
          field: "visibility",
          message: "Visibility missing",
        },
      ],
      false
    );
    await openEntryForm();
    key(AIR, "284");
    pasteTooLong();
    approve();
    expect(await screen.findByText(NO_VISIBILITY)).toBeTruthy();
    expect(screen.getByText(NOT_USED)).toBeTruthy();
    nothingWritten();
  });

  const SEND_QUESTION = { name: "Confirm send" };
  const openQuestions = () => [
    ...screen.queryAllByRole("alertdialog"),
    ...screen.queryAllByRole("group", SEND_QUESTION),
  ];
  async function askToSend(button: string) {
    await openEntryForm();
    key(AIR, "284");
    key(RAIN, "3");
    approve();
    await screen.findByText(APPROVED_TEXT);
    clickButton(button);
  }
  // Every question of the form: a new one belongs in this list.
  const QUESTIONS: Record<string, () => Promise<unknown>> = {
    "approving with notes": async () => {
      checked([
        { code: "c", field: "wind_gust", message: "A", severity: "warning" },
      ]);
      await openEntryForm();
      key(AIR, "284");
      key(RAIN, "3");
      approve();
    },
    email: () => askToSend("Email observation"),
    "replacing an entry": async () => {
      await openHeldHour(ACCEPTED);
      key(AIR, "284");
      key(RAIN, "3");
      approve();
    },
    WIS2: () => askToSend("Send last obs"),
  };
  const REFUSED: Record<string, () => void> = {
    "a digit": () => key(RAIN, "7"),
    "a paste": () => pasteTooLong(),
  };

  it.each(
    Object.keys(QUESTIONS).flatMap((question) =>
      Object.keys(REFUSED).map((refused) => [question, refused])
    )
  )("closes the question about %s after %s", async (question, refused) => {
    await QUESTIONS[question]?.();
    await waitFor(() => expect(openQuestions()).toHaveLength(1));
    const accepted = mocks.accept.mock.calls.length;
    REFUSED[refused]?.();
    expect(openQuestions()).toHaveLength(0);
    expect(mocks.accept).toHaveBeenCalledTimes(accepted);
    expect(mocks.email).not.toHaveBeenCalled();
    expect(mocks.publish).not.toHaveBeenCalled();
    expect(mocks.correct).not.toHaveBeenCalled();
  });

  it.each(Object.keys(QUESTIONS))(
    "closes the question about %s when the station amounts arrive",
    async (question) => {
      let load: (value: unknown) => void = () => undefined;
      mocks.settings.mockReturnValue(
        new Promise((resolve) => {
          load = resolve;
        })
      );
      await QUESTIONS[question]?.();
      await waitFor(() => expect(openQuestions()).toHaveLength(1));
      act(() =>
        load({
          data: {
            pending: [],
            qfe_offset_hpa: 0.3,
            qnh_offset_hpa: 0.1,
            sea_level_offset_hpa: 1,
            station_id: "78958",
            total_correction_hpa: 0,
          },
        })
      );
      await waitFor(() => expect(openQuestions()).toHaveLength(0));
      expect(mocks.email).not.toHaveBeenCalled();
      expect(mocks.publish).not.toHaveBeenCalled();
    }
  );

  it.each(Object.keys(QUESTIONS))(
    "does not find the question about %s open after a look at the archive",
    async (question) => {
      await QUESTIONS[question]?.();
      await waitFor(() => expect(openQuestions()).toHaveLength(1));
      clickButton("Observation archive");
      fireEvent.click(screen.getByRole("button", { name: CONTINUE_OR_NEW }));
      expect(screen.getByLabelText(AIR)).toBeTruthy();
      expect(openQuestions()).toHaveLength(0);
    }
  );

  describe("an answer that comes after the question would be out of date", () => {
    const NOTE = {
      code: "c",
      field: "wind_gust",
      message: "A",
      severity: "warning",
    };
    const lookAtArchive = () => {
      clickButton("Observation archive");
      fireEvent.click(screen.getByRole("button", { name: CONTINUE_OR_NEW }));
    };
    /** The next answer of `mock` waits until it is let go. */
    function holdBack(mock: typeof mocks.validate) {
      let answer: (value: unknown) => void = () => undefined;
      mock.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answer = resolve;
          })
      );
      return (value: unknown) => act(async () => answer(value));
    }

    it.each([
      ["a look at the archive", lookAtArchive],
      ["a digit that was not used", () => key(RAIN, "7")],
    ])("opens no question about notes after %s", async (_name, meanwhile) => {
      await openEntryForm();
      key(AIR, "284");
      const answer = holdBack(mocks.validate);
      approve();
      await waitFor(() => expect(mocks.validate).toHaveBeenCalled());
      meanwhile();
      await answer({ data: { issues: [NOTE], valid: true } });
      expect(await screen.findByText(LEFT)).toBeTruthy();
      expect(openQuestions()).toHaveLength(0);
      nothingWritten();
      checked([NOTE]);
      approve();
      await waitFor(() => expect(openQuestions()).toHaveLength(1));
      nothingWritten();
    });

    it.each([
      ["Save draft", () => clickButton("Save draft")],
      ["Save and approve", approve],
    ])("opens no question about an entry after %s", async (_name, save) => {
      await openHeldHour(ACCEPTED);
      key(AIR, "284");
      key(RAIN, "3");
      const answer = holdBack(mocks.validate);
      const calls = mocks.validate.mock.calls.length;
      save();
      await waitFor(() =>
        expect(mocks.validate.mock.calls.length).toBeGreaterThan(calls)
      );
      lookAtArchive();
      await answer({ data: { issues: [], valid: true } });
      expect(await screen.findByText(DRAFT_NOT_SAVED)).toBeTruthy();
      expect(openQuestions()).toHaveLength(0);
      nothingWritten();
      save();
      await waitFor(() => expect(openQuestions()).toHaveLength(1));
      nothingWritten();
    });

    it("keeps a draft that was saved while the archive was open", async () => {
      await openEntryForm();
      key(AIR, "284");
      const answer = holdBack(mocks.create);
      clickButton("Save draft");
      await waitFor(() => expect(mocks.create).toHaveBeenCalled());
      lookAtArchive();
      await answer({ data: SAVED });
      expect(await screen.findByText(DRAFT_SAVED)).toBeTruthy();
      expect(openQuestions()).toHaveLength(0);
    });
  });

  it("stays when the sign beside the refused digits is typed, and asks", async () => {
    const CHANGE = "24-hour Barometric Change (P24P24P24)";
    await openEntryForm();
    key(CHANGE, "012");
    box(CHANGE).setSelectionRange(0, 3);
    const clipboardData = { getData: () => "80345" };
    expect(fireEvent.paste(box(CHANGE), { clipboardData })).toBe(false);
    key("Ind. & Sign (5j1)", "8");
    expect(screen.getByText(NOT_USED)).toBeTruthy();
    approve();
    const question = await screen.findByRole("alertdialog");
    expect(question.textContent).toMatch(ONE_NOTE);
    nothingWritten();
  });

  it("keeps the sign box of a recovered minus open while the archive is read", async () => {
    await openEntryForm();
    key(AIR, "284");
    cleanup();
    const [name = ""] = Object.keys(localStorage);
    const kept = localStorage.getItem(name) ?? "";
    expect(kept).toContain('"air_temp":"284"');
    localStorage.setItem(
      name,
      kept.replace('"air_temp":"284"', '"air_temp":"1050"')
    );
    render(<ERegister keepsTyped />);
    fireEvent.click(await screen.findByRole("button", { name: CONTINUE }));
    const sign = () =>
      screen.getAllByLabelText<HTMLInputElement>(SIGN_OF_AIR)[0];
    await waitFor(() => expect(sign()?.value).toBe("1"));
    fireEvent.change(sign() as HTMLInputElement, { target: { value: "" } });
    clickButton("Observation archive");
    fireEvent.click(screen.getByRole("button", { name: CONTINUE }));
    expect(sign()?.readOnly).toBe(false);
    fireEvent.change(sign() as HTMLInputElement, { target: { value: "1" } });
    expect(box(AIR).value).toBe("050");
    expect(sign()?.value).toBe("1");
  });

  it("says so for a digit that iR does not take, typed over another one", async () => {
    await openEntryForm();
    key(RAIN, "3");
    key(RAIN, "7");
    expect(box(RAIN).value).toBe("3");
    approve();
    await screen.findByRole("alertdialog");
    expect(screen.getByText(ONE_DIGIT)).toBeTruthy();
    nothingWritten();
  });

  it("goes with the form when an empty one is started", async () => {
    await openEntryForm();
    key(AIR, "284");
    pasteTooLong();
    clickButton("Observation archive");
    fireEvent.click(screen.getByRole("button", { name: CONTINUE }));
    expect(screen.getByText(NOT_USED)).toBeTruthy();
    clickButton("Observation archive");
    clickButton("Remove it and start empty");
    expect(screen.queryByText(NOT_USED)).toBeNull();
  });
});
