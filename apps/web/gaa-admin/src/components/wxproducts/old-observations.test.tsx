import type { OldHour, SheetReport } from "@barrelsgd/api-client";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  access: vi.fn(),
  approve: vi.fn(),
  check: vi.fn(),
  correct: vi.fn(),
  enter: vi.fn(),
  held: vi.fn(),
  list: vi.fn(),
  load: vi.fn(),
  refetch: vi.fn(),
  refuse: vi.fn(),
  push: vi.fn(),
  takeBack: vi.fn(),
  user: vi.fn(),
  validate: vi.fn(),
}));

vi.mock("@/lib/page-account-client", () => ({
  useAccountClient: () => "page-client",
}));
vi.mock("next/navigation", async (original) => ({
  ...(await original<object>()),
  useRouter: () => ({ push: mocks.push }),
}));
vi.mock("@barrelsgd/auth", async (original) => ({
  ...(await original<object>()),
  useSessionUser: () => mocks.user(),
}));
vi.mock("@barrelsgd/api-client", async (original) => ({
  ...(await original<object>()),
  eregisterApproveOldHours: mocks.approve,
  eregisterCheckOldSheet: mocks.check,
  eregisterCorrectOldHour: mocks.correct,
  eregisterEnterOldHour: mocks.enter,
  eregisterListRegisterObservations: mocks.held,
  eregisterLoadOldSheet: mocks.load,
  eregisterRefuseOldHour: mocks.refuse,
  eregisterTakeBackOldHour: mocks.takeBack,
  eregisterValidateSynopObservation: mocks.validate,
  useAuthGetEffectiveAccess: () => mocks.access(),
  useEregisterListOldHours: mocks.list,
}));

import { OldObservations } from "./old-observations";

const T_23_00 = /23:00/u;
const T_1_HOUR_APPROVED = /1 hour approved/u;
const T_APPROVE_N = /^Approve \d/u;
const T_REFUSE = /^Refuse/u;
const T_TAKE_BACK = /^Take back/u;
const T_IT_CAN_BE_ENTERED_AGAIN = /It can be entered again/u;
const T_1999_06_01_23_00_IN_GRENADA = /1999-06-01 23:00 in Grenada/u;
const T_AIR_TEMP = /^Air Temperature/u;
const T_1999_06_02_03_00_UTC_IS_SAVE = /1999-06-02 03:00 UTC is saved/u;
const T_1999_06_02_04_00 = /1999-06-02 04:00/u;
const T_ROW_10_1999_06_02_00_00_GREN = /Row 10, 1999-06-02 00:00 Grenada time/u;
const T_TOO_HIGH = /Too high\./u;
const T_2_HOURS_OF_THE_MONTH_HAVE_NO = /without a row in the file: 2 hours/u;
const T_ANOTHER_PERSON_HAS_TO_APPROV = /Another person has to approve them/u;
const T_HAS_THE_NEXT_HOUR =
  /03:00 UTC is saved .* has the next hour, 1999-06-02 04:00 UTC, already/u;
const T_SAY_WHY = /Say why the hour is corrected/u;
const T_REASON_FOR = /^Reason for the correction/u;
const T_THE_CORRECTION_OF = /The correction of 1999-06-02 03:00 UTC waits/u;
const T_284_BECOMES_274 = /: 284 becomes 274$/u;
const T_HZ_BECOMES_EMPTY = /: HZ becomes empty$/u;
const T_SEND = /^Send/u;

const OBSERVER = ["eregister.observe"];
const QC = [
  "eregister.qc",
  "eregister.observations.accept",
  "eregister.observations.reject",
];
const SAM = { email: "sam@example.test", full_name: "Sam", id: "sam" };
const OK = { response: { ok: true, status: 204 } };

function signIn(permission_keys: string[]) {
  mocks.access.mockReturnValue({
    data: { is_superuser: false, permission_keys },
  });
}

function oldHour(over: Partial<OldHour> = {}): OldHour {
  return {
    calculated: [],
    coded: null,
    entered_at: "2026-12-29T12:00:00Z",
    entered_by_name: "Pat Observer",
    file_name: "june.xlsx",
    id: "11111111-1111-4111-8111-111111111111",
    issues: [],
    observed_at: "1999-06-02T03:00:00Z",
    origin: "sheet",
    own: false,
    sheet_row: 9,
    workbook: { air_temp: "284" } as OldHour["workbook"],
    ...over,
  };
}

function serve(hours: OldHour[]) {
  mocks.list.mockImplementation((options: { query?: { day: string } }) => ({
    data: {
      days: hours.length
        ? [{ day: "1999-06-01", own: 0, waiting: hours.length }]
        : [],
      hours: options.query ? hours : [],
    },
    isError: false,
    isPending: false,
    refetch: mocks.refetch,
  }));
}

function report(over: Partial<SheetReport> = {}): SheetReport {
  return {
    gaps: [],
    hours: [],
    month: "1999-06",
    ready: 0,
    saved: false,
    ...over,
  };
}

const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.user.mockReturnValue(SAM);
  signIn(QC);
  serve([]);
  mocks.held.mockResolvedValue({ data: { observations: [] } });
});

it("offers nothing without access to the register", () => {
  signIn([]);
  render(<OldObservations />);
  expect(screen.queryByRole("button")).toBeNull();
  expect(mocks.list).not.toHaveBeenCalled();
});

describe("approving", () => {
  it("never takes a kept copy of the list for the present one", () => {
    render(<OldObservations />);
    expect(mocks.list).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        query: expect.objectContaining({ staleTime: 0 }),
      })
    );
  });

  const own = oldHour({
    id: "22222222-2222-4222-8222-222222222222",
    observed_at: "1999-06-02T02:00:00Z",
    own: true,
  });

  it("shows the hour in Grenada time with its source and approves only others' hours", async () => {
    serve([own, oldHour()]);
    mocks.approve.mockResolvedValue({
      data: { approved: 1, not_approved: [] },
    });
    render(<OldObservations />);
    press("1999-06-01 (2)");
    const row = screen.getByRole("row", { name: T_23_00 });
    expect(within(row).getByText("284")).toBeTruthy();
    expect(row.textContent).toContain("Pat Observer");
    expect(row.textContent).toContain("june.xlsx, row 9");
    press("Approve 1 hour");
    await screen.findByText(T_1_HOUR_APPROVED);
    expect(mocks.approve).toHaveBeenCalledWith(
      expect.objectContaining({
        body: { ids: [oldHour().id] },
        client: "page-client",
      })
    );
    expect(mocks.refetch).toHaveBeenCalled();
  });

  it("shows what will be stored, what was entered instead, the notes and the warnings", () => {
    serve([
      oldHour({
        calculated: [
          { entered: "0100", field: "dew_point" },
          { entered: null, field: "visibility" },
        ],
        issues: [
          {
            code: "remark_cut",
            field: "s3_remarks",
            message: "The remark was cut.",
            severity: "warning",
          },
        ],
        workbook: {
          dew_point: "0221",
          metar_text: "METAR TGPY",
          notes: "Page is torn",
          visibility: "70",
        } as OldHour["workbook"],
      }),
    ]);
    render(<OldObservations />);
    press("1999-06-01 (1)");
    const row = screen.getByRole("row", { name: T_23_00 });
    expect(row.textContent).toContain("0221calculated, entered: 0100");
    expect(row.textContent).toContain("70calculated");
    for (const text of ["METAR TGPY", "Page is torn", "The remark was cut."]) {
      expect(within(row).getByText(text)).toBeTruthy();
    }
    expect(
      screen.getByRole("region", { name: "Warnings" }).textContent
    ).toContain("23:00: The remark was cut.");
    expect(screen.getByRole("columnheader", { name: "Notes" })).toBeTruthy();
  });

  it("names the hours that were not approved", async () => {
    serve([oldHour()]);
    mocks.approve.mockResolvedValue({
      data: {
        approved: 0,
        not_approved: [
          {
            id: oldHour().id,
            observed_at: "1999-06-02T03:00:00Z",
            reason: "The register has this hour already.",
          },
        ],
      },
    });
    render(<OldObservations />);
    press("1999-06-01 (1)");
    press("Approve 1 hour");
    expect((await screen.findByRole("alert")).textContent).toContain(
      "1999-06-02 03:00 UTC: The register has this hour already."
    );
  });

  it("gives an observer no approval and only their own hours to take back", () => {
    signIn(OBSERVER);
    serve([own, oldHour()]);
    render(<OldObservations />);
    press("1999-06-01 (2)");
    expect(screen.queryByRole("button", { name: T_APPROVE_N })).toBeNull();
    expect(screen.queryByRole("button", { name: T_REFUSE })).toBeNull();
    expect(screen.getByRole("button", { name: T_TAKE_BACK })).toBeTruthy();
  });

  it("takes one's own hour back instead of refusing it", async () => {
    signIn(OBSERVER);
    serve([own]);
    mocks.takeBack.mockResolvedValue(OK);
    render(<OldObservations />);
    press("1999-06-01 (1)");
    press("Take back 1999-06-02 02:00 UTC");
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox"), {
      target: { value: "Wrong day" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Take back" }));
    await waitFor(() =>
      expect(mocks.takeBack).toHaveBeenCalledWith(
        expect.objectContaining({ path: { old_hour_id: own.id } })
      )
    );
    expect(mocks.refuse).not.toHaveBeenCalled();
  });

  it("refuses an hour only with a reason", async () => {
    serve([oldHour()]);
    mocks.refuse.mockResolvedValue(OK);
    render(<OldObservations />);
    press("1999-06-01 (1)");
    press("Refuse 1999-06-02 03:00 UTC");
    const dialog = await screen.findByRole("dialog");
    const confirm = within(dialog).getByRole("button", { name: "Refuse" });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(dialog).getByRole("textbox"), {
      target: { value: "Dry bulb misread" },
    });
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(mocks.refuse).toHaveBeenCalledWith(
        expect.objectContaining({
          body: { reason: "Dry bulb misread" },
          path: { old_hour_id: oldHour().id },
        })
      )
    );
    await screen.findByText(T_IT_CAN_BE_ENTERED_AGAIN);
  });
});

describe("typing one hour", () => {
  function open(day: string) {
    const view = render(<OldObservations />);
    press("Type or correct an hour");
    fireEvent.change(screen.getByLabelText("Date (UTC)"), {
      target: { value: day },
    });
    fireEvent.change(screen.getByLabelText("Hour (UTC)"), {
      target: { value: "03" },
    });
    return view;
  }

  it("takes no day before the archive or too young for it", () => {
    open("1983-12-31");
    const button = screen.getByRole("button", { name: "Open this hour" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Date (UTC)"), {
      target: { value: new Date().toISOString().slice(0, 10) },
    });
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });

  it("sends the chosen hour for approval and opens the next one empty", async () => {
    mocks.enter.mockResolvedValue(OK);
    open("1999-06-02");
    press("Open this hour");
    await screen.findByLabelText(T_AIR_TEMP);
    expect(screen.getByText(T_1999_06_01_23_00_IN_GRENADA)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save draft" })).toBeNull();
    fireEvent.change(screen.getByLabelText(T_AIR_TEMP), {
      target: { value: "284" },
    });
    press("Send for approval");
    await screen.findByText(T_1999_06_02_03_00_UTC_IS_SAVE);
    const { body, client } = mocks.enter.mock.calls[0]?.[0] ?? {};
    expect(client).toBe("page-client");
    expect(body.observed_at).toBe("1999-06-02T03:00:00.000Z");
    expect(body.workbook).toMatchObject({
      day: "02",
      air_temp: "284",
      time_utc: "03",
    });
    expect(
      screen.getByRole("heading", { name: T_1999_06_02_04_00 })
    ).toBeTruthy();
    expect((screen.getByLabelText(T_AIR_TEMP) as HTMLInputElement).value).toBe(
      ""
    );
  });

  it("does not open the next hour when the register has it", async () => {
    mocks.enter.mockResolvedValue(OK);
    open("1999-06-02");
    press("Open this hour");
    await screen.findByLabelText(T_AIR_TEMP);
    mocks.held.mockResolvedValue({
      data: { observations: [{ state: "historical" }] },
    });
    press("Send for approval");
    await screen.findByText(T_HAS_THE_NEXT_HOUR);
    expect(screen.queryByLabelText(T_AIR_TEMP)).toBeNull();
  });

  it("asks before a link drops a typed hour", async () => {
    open("1999-06-02");
    press("Open this hour");
    await screen.findByLabelText(T_AIR_TEMP);
    const link = screen.getByRole("link", { name: "Back to the register" });
    fireEvent.change(screen.getByLabelText(T_AIR_TEMP), {
      target: { value: "284" },
    });
    // False: the click was stopped before the link itself saw it.
    expect(fireEvent.click(link)).toBe(false);
    fireEvent.click(await screen.findByRole("button", { name: "Stay here" }));
    expect(mocks.push).not.toHaveBeenCalled();
    expect((screen.getByLabelText(T_AIR_TEMP) as HTMLInputElement).value).toBe(
      "284"
    );
    fireEvent.click(link);
    fireEvent.click(
      await screen.findByRole("button", { name: "Leave and lose it" })
    );
    expect(mocks.push).toHaveBeenCalledWith("/wxproducts/hourly");
  });

  it("starts empty for another account", async () => {
    const view = open("1999-06-02");
    press("Open this hour");
    await screen.findByLabelText(T_AIR_TEMP);
    fireEvent.change(screen.getByLabelText(T_AIR_TEMP), {
      target: { value: "284" },
    });
    mocks.user.mockReturnValue({ ...SAM, id: "pat" });
    view.rerender(<OldObservations />);
    press("Type or correct an hour");
    expect(screen.queryByLabelText(T_AIR_TEMP)).toBeNull();
  });

  it("keeps what was typed when the hour is refused, and while another part is open", async () => {
    mocks.enter.mockResolvedValue({
      error: { detail: "This hour is waiting for approval already." },
      response: { ok: false, status: 409 },
    });
    open("1999-06-02");
    press("Open this hour");
    await screen.findByLabelText(T_AIR_TEMP);
    fireEvent.change(screen.getByLabelText(T_AIR_TEMP), {
      target: { value: "284" },
    });
    press("Send for approval");
    await screen.findByText("This hour is waiting for approval already.");
    press("Approve");
    press("Type or correct an hour");
    expect((screen.getByLabelText(T_AIR_TEMP) as HTMLInputElement).value).toBe(
      "284"
    );
  });
});

describe("correcting a kept hour", () => {
  const kept = {
    body: { air_temp: "284", day: "02", time_utc: "03", source: "x" },
    id: "22222222-2222-4222-8222-222222222222",
    observed_at: "1999-06-02T03:00:00Z",
    state: "historical",
    updated_at: "2026-12-29T12:00:00.123456Z",
  };
  const CORRECT = [...OBSERVER, "eregister.observations.correct"];
  function open(record: object) {
    mocks.held.mockResolvedValue({ data: { observations: [record] } });
    render(<OldObservations />);
    press("Type or correct an hour");
    fireEvent.change(screen.getByLabelText("Date (UTC)"), {
      target: { value: "1999-06-02" },
    });
    fireEvent.change(screen.getByLabelText("Hour (UTC)"), {
      target: { value: "03" },
    });
    press("Open this hour");
  }

  it("opens a record that keeps its values under workbook", async () => {
    signIn(CORRECT);
    open({ ...kept, body: { source: "x", workbook: kept.body } });
    expect(
      ((await screen.findByLabelText(T_AIR_TEMP)) as HTMLInputElement).value
    ).toBe("284");
  });

  it("sends the changed hour with a reason to a second person", async () => {
    signIn(CORRECT);
    mocks.correct.mockResolvedValue(OK);
    open(kept);
    const cell = (await screen.findByLabelText(T_AIR_TEMP)) as HTMLInputElement;
    expect(cell.value).toBe("284");
    fireEvent.change(cell, { target: { value: "274" } });
    press("Send for approval");
    await screen.findByText(T_SAY_WHY);
    expect(mocks.correct).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(T_REASON_FOR), {
      target: { value: "Misread" },
    });
    press("Send for approval");
    await screen.findByText(T_THE_CORRECTION_OF);
    const { body } = mocks.correct.mock.calls[0]?.[0] ?? {};
    expect(body).toMatchObject({
      observation_id: kept.id,
      reason: "Misread",
      updated_at: kept.updated_at,
      workbook: { air_temp: "274", day: "02", time_utc: "03" },
    });
    // No default of a new observation slips in as a change nobody made.
    expect(body.workbook.wind_indicator).toBe("");
    expect(mocks.enter).not.toHaveBeenCalled();
  });

  it.each([
    ["a daily entry", { ...kept, state: "accepted" }, CORRECT],
    ["your account cannot correct it", kept, OBSERVER],
  ])("does not open: %s", async (text, record, keys) => {
    signIn(keys);
    open(record);
    expect((await screen.findByRole("alert")).textContent).toContain(text);
    expect(screen.queryByLabelText(T_AIR_TEMP)).toBeNull();
  });

  it("opens nothing when the register does not answer", async () => {
    mocks.held.mockResolvedValue({ error: {} });
    render(<OldObservations />);
    press("Type or correct an hour");
    fireEvent.change(screen.getByLabelText("Date (UTC)"), {
      target: { value: "1999-06-02" },
    });
    press("Open this hour");
    await screen.findByText("The register did not answer. Try again.");
    expect(screen.queryByLabelText(T_AIR_TEMP)).toBeNull();
  });

  it("shows the approver the reason and every value that changes", () => {
    serve([
      oldHour({
        correction: {
          changes: [
            { after: "274", before: "284", field: "air_temp" },
            { after: null, before: "HZ", field: "s3_remarks" },
          ],
          observation_id: kept.id,
          reason: "Misread",
        },
        origin: "typed",
      }),
    ]);
    render(<OldObservations />);
    press("1999-06-01 (1)");
    const part = within(screen.getByRole("region", { name: "Corrections" }));
    expect(part.getByText("Reason: Misread")).toBeTruthy();
    expect(part.getByText(T_284_BECOMES_274)).toBeTruthy();
    expect(part.getByText(T_HZ_BECOMES_EMPTY)).toBeTruthy();
  });
});

describe("uploading a sheet", () => {
  const file = new File(["x"], "june.csv", { type: "text/csv" });
  function choose() {
    render(<OldObservations />);
    press("Upload a sheet");
    fireEvent.change(screen.getByLabelText("Hourly sheet of one month"), {
      target: { files: [file] },
    });
    press("Check the file");
  }

  it("saves nothing before the person has seen the check", async () => {
    const checked = report({
      gaps: [
        {
          first: "1999-06-02T05:00:00Z",
          hours: 2,
          last: "1999-06-02T06:00:00Z",
        },
      ],
      hours: [
        {
          issues: [],
          observed_at: "1999-06-02T03:00:00Z",
          row: 9,
          status: "ready",
        },
        {
          issues: [
            {
              code: "range",
              field: "air_temp",
              message: "Too high.",
              severity: "error",
            },
          ],
          observed_at: "1999-06-02T04:00:00Z",
          row: 10,
          status: "problem",
        },
      ],
      ready: 1,
    });
    mocks.check.mockResolvedValue({ data: checked });
    mocks.load.mockResolvedValue({ data: { ...checked, saved: true } });
    choose();
    await screen.findByText("1 hour of 1999-06 can be saved.");
    expect(screen.getByText(T_ROW_10_1999_06_02_00_00_GREN)).toBeTruthy();
    expect(screen.getByText(T_TOO_HIGH)).toBeTruthy();
    expect(screen.getByText(T_2_HOURS_OF_THE_MONTH_HAVE_NO)).toBeTruthy();
    expect(mocks.load).not.toHaveBeenCalled();
    press("Send 1 hour for approval");
    await screen.findByText(T_ANOTHER_PERSON_HAS_TO_APPROV);
    expect(mocks.load).toHaveBeenCalledWith(
      expect.objectContaining({ body: { file }, client: "page-client" })
    );
    expect(screen.queryByRole("button", { name: T_SEND })).toBeNull();
  });

  it("shows which columns another layout lacks", async () => {
    mocks.check.mockResolvedValue({
      error: { detail: "These columns are missing: Dry Bulb." },
      response: { ok: false, status: 422 },
    });
    choose();
    expect((await screen.findByRole("alert")).textContent).toBe(
      "These columns are missing: Dry Bulb."
    );
    expect(screen.queryByRole("button", { name: T_SEND })).toBeNull();
  });
});
