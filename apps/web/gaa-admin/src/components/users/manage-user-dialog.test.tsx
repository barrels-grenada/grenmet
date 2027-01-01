import type { RolePublic, UserPublic } from "@barrelsgd/api-client";
import {
  authGetRoleAssignmentsQueryKey,
  configureApiClient,
} from "@barrelsgd/api-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { StrictMode } from "react";
import { toast } from "sonner";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { grenadaToday } from "@/components/hr/expiry";
import {
  DEPARTMENT_TRANSFER_WARNING,
  END_DATE_EXPLANATION,
} from "@/lib/employment-end";
import { reportError } from "@/lib/report-error";
import {
  CHANGED_ELSEWHERE_NOTICE,
  MOVED_GRADE_NOTICE,
} from "./employment-section";
import { ManageUserDialog, NO_EMPLOYMENT_NOTICE } from "./manage-user-dialog";
import { SignalCmsProvider } from "./signal-cms";

const actor = vi.hoisted(() => ({ is_superuser: true }));
vi.mock("@barrelsgd/auth", () => ({ useSessionUser: () => actor }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock("./account-activation", () => ({ AccountActivation: () => null }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const BASE = "http://localhost";
const DELEGATION_EXPLANATION =
  /Delegated access ends when your authority ends/u;
const CLASS_SEPARATOR = /\s+/u;
/** A grid-cols-2 that applies below md (no responsive prefix). */
const BARE_GRID_COLS_TWO = /(^|\s)grid-cols-2(\s|$)/u;
const SUPERUSER_NAME = /superuser/iu;
const NOT_ASSIGNED = /was not assigned/u;
const IDENTITY_CONFIRMED = /is here, and I know who they are/u;
const SETUP_REASON = /^Reason/u;

const CLOSED_UNTIL = /29 January 2027/u;

const ROLES: RolePublic[] = [
  {
    id: "r-staff",
    name: "staff",
    description: "",
    created_at: "2026-01-01T00:00:00+0000",
    updated_at: "2026-01-01T00:00:00+0000",
  },
];

const USER: UserPublic = {
  id: "u-1",
  email: "jcharles@example.com",
  username: "jcharles",
  first_name: "Alder",
  last_name: "Example01",
  full_name: "Alder Example01",
  is_active: true,
  is_superuser: false,
  created_at: "2026-01-01T00:00:00+0000",
  updated_at: "2026-01-01T00:00:00+0000",
};

const DEPARTMENTS = {
  data: [
    { id: "dept_met", name: "Meteorological Department" },
    { id: "dept_admin", name: "Administration" },
  ],
  count: 2,
};

/** What the API holds for the person: read again before CMS access is changed. */
let storedUser: Partial<UserPublic> = USER;
const server = setupServer(
  http.get(`${BASE}/api/v1/auth/users/u-1`, () =>
    HttpResponse.json(storedUser)
  ),
  http.get(`${BASE}/api/v1/hr/departments`, () =>
    HttpResponse.json(DEPARTMENTS)
  ),
  http.get(`${BASE}/api/v1/auth/role-assignments`, () =>
    HttpResponse.json({ data: [], count: 0, page: 1, size: 100 })
  )
);

beforeAll(() => {
  configureApiClient({ baseURL: BASE });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => {
  server.resetHandlers();
  actor.is_superuser = true;
  storedUser = USER;
});
afterAll(() => server.close());

/** The Assign button, once it is known which roles the person has already. */
async function readyAssign() {
  const assign = screen.getByRole("button", { name: "Assign" });
  await waitFor(() => expect(assign).toBeEnabled());
  return assign;
}

function renderDialog(
  roles: RolePublic[] = ROLES,
  user = USER,
  isSignalCmsOn = false
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const tree = (person: UserPublic) => (
    <QueryClientProvider client={queryClient}>
      <SignalCmsProvider isOn={isSignalCmsOn}>
        <ManageUserDialog open roles={roles} user={person} />
      </SignalCmsProvider>
    </QueryClientProvider>
  );
  const view = render(tree(user));
  return {
    ...view,
    queryClient,
    showUser: (person: UserPublic) => view.rerender(tree(person)),
  };
}

/**
 * Records whether the changed-elsewhere notice is ever added to the page, even
 * for one render: every added node is inspected as it arrives, so a notice that
 * appears and disappears before the next check is still caught.
 */
function watchForNotice() {
  let flashed = false;
  const watcher = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node.textContent?.includes(CHANGED_ELSEWHERE_NOTICE))
          flashed = true;
      }
    }
  });
  watcher.observe(document.body, { childList: true, subtree: true });
  return {
    /** Stops watching and says whether the notice ever showed. */
    stop() {
      for (const record of watcher.takeRecords()) {
        for (const node of record.addedNodes) {
          if (node.textContent?.includes(CHANGED_ELSEWHERE_NOTICE)) {
            flashed = true;
          }
        }
      }
      watcher.disconnect();
      return flashed;
    },
  };
}

/** Lets any late render or request settle before a final check. */
const settle = () =>
  act(() => new Promise((resolve) => setTimeout(resolve, 50)));

/** No employment record yet: a 404 puts the section in create mode. */
const noRecord = () =>
  http.get(
    `${BASE}/api/v1/hr/employment/u-1`,
    () => new HttpResponse(null, { status: 404 })
  );

describe("ManageUserDialog — department & employment", () => {
  it("shows bounded staff delegation and hides platform controls for managers", async () => {
    actor.is_superuser = false;
    server.use(
      http.get(`${BASE}/api/v1/hr/employment/u-1`, () =>
        HttpResponse.json({
          id: "e-1",
          user_id: "u-1",
          organisation_id: "gaa",
          employee_number: "MET-9",
          department_id: "dept_met",
          status: "ACTIVE",
        })
      )
    );
    renderDialog();
    expect(await screen.findByText(DELEGATION_EXPLANATION)).toBeInTheDocument();
    expect(screen.queryByLabelText("Assignment scope")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Deactivate account" })
    ).not.toBeInTheDocument();
  });
  it("assigns a department when the user has no record yet (POST)", async () => {
    const posted: unknown[] = [];
    server.use(
      // No employment record yet → 404, which puts the section in create mode.
      http.get(
        `${BASE}/api/v1/hr/employment/u-1`,
        () => new HttpResponse(null, { status: 404 })
      ),
      http.post(`${BASE}/api/v1/hr/employment/u-1`, async ({ request }) => {
        posted.push(await request.json());
        return HttpResponse.json(
          {
            id: "e-1",
            user_id: "u-1",
            employee_number: "MET-9",
            department_id: "dept_met",
            employment_type: "FULL_TIME",
            status: "ACTIVE",
          },
          { status: 201 }
        );
      })
    );

    renderDialog();

    const assignBtn = await screen.findByRole("button", {
      name: "Assign to department",
    });
    fireEvent.change(screen.getByLabelText("Department"), {
      target: { value: "dept_met" },
    });
    fireEvent.change(screen.getByLabelText("Employee #"), {
      target: { value: "MET-9" },
    });
    fireEvent.change(screen.getByLabelText("Position"), {
      target: { value: "Forecaster" },
    });
    fireEvent.click(assignBtn);

    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual({
      employee_number: "MET-9",
      department_id: "dept_met",
      position: "Forecaster",
    });
  });

  it("edits an existing employment record (PATCH with wrapper)", async () => {
    const patched: unknown[] = [];
    server.use(
      http.get(`${BASE}/api/v1/hr/employment/u-1`, () =>
        HttpResponse.json({
          id: "e-1",
          user_id: "u-1",
          employee_number: "MET-1",
          department_id: "dept_met",
          position: "Observer",
          employment_type: "FULL_TIME",
          status: "ACTIVE",
        })
      ),
      http.patch(`${BASE}/api/v1/hr/employment/u-1`, async ({ request }) => {
        patched.push(await request.json());
        return HttpResponse.json({}, { status: 200 });
      })
    );

    renderDialog();

    const saveBtn = await screen.findByRole("button", {
      name: "Save employment",
    });
    // Fields are pre-seeded from the existing record.
    expect(
      (screen.getByLabelText("Employee #") as HTMLInputElement).value
    ).toBe("MET-1");
    fireEvent.change(screen.getByLabelText("Status"), {
      target: { value: "INACTIVE" },
    });
    fireEvent.click(saveBtn);
    // Inactive ends every role, so the save waits for confirmation.
    expect(patched).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Confirm and save" }));

    await waitFor(() => expect(patched).toHaveLength(1));
    // Only the changed status is sent; unchanged fields are not.
    expect(patched[0]).toEqual({ employment: { status: "INACTIVE" } });
  });

  it("confirms a status change to Inactive or Terminated before saving, naming the roles consequence", async () => {
    const bodies: unknown[] = [];
    server.use(recordWith({}), patchRecord(bodies));
    renderDialog();
    fireEvent.change(await screen.findByLabelText("Status"), {
      target: { value: "TERMINATED" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save employment" }));
    expect(screen.getByText(CONFIRM_TITLE)).toBeInTheDocument();
    expect(
      screen.getByText(
        "This ends all of this person's roles in the organisation; they must be granted again if they return."
      )
    ).toBeInTheDocument();
    expect(bodies).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Go back" }));
    expect(bodies).toHaveLength(0);
    expect(screen.getByLabelText("Status")).toHaveValue("TERMINATED");

    fireEvent.click(screen.getByRole("button", { name: "Save employment" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm and save" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toEqual({ employment: { status: "TERMINATED" } });
  });

  it("does not stop a reinstatement to Active for confirmation", async () => {
    const bodies: unknown[] = [];
    server.use(recordWith({ status: "INACTIVE" }), patchRecord(bodies));
    renderDialog();
    fireEvent.change(await screen.findByLabelText("Status"), {
      target: { value: "ACTIVE" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save employment" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(screen.queryByText(CONFIRM_TITLE)).not.toBeInTheDocument();
  });

  it("does not overwrite another admin's changes to fields this admin did not edit", async () => {
    const bodies: unknown[] = [];
    let getCount = 0;
    server.use(
      http.get(`${BASE}/api/v1/hr/employment/u-1`, () => {
        getCount += 1;
        // The first read is this form's load. Later reads show another admin's edits:
        // a new position, and a moved department and status.
        return HttpResponse.json(
          getCount === 1
            ? RECORD
            : {
                ...RECORD,
                department_id: "dept_admin",
                position: "Senior Observer",
                status: "INACTIVE",
              }
        );
      }),
      patchRecord(bodies)
    );
    renderDialog();
    fireEvent.change(await screen.findByLabelText("Employee #"), {
      target: { value: "MET-2" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save employment" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toEqual({ employment: { employee_number: "MET-2" } });

    // Wait for the refetch that carries the other admin's position change. The
    // form says the record changed, but keeps what this admin loaded.
    await waitFor(() => expect(getCount).toBeGreaterThanOrEqual(2));
    expect(
      await screen.findByText(CHANGED_ELSEWHERE_NOTICE)
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Position")).toHaveValue("Observer");
    fireEvent.change(screen.getByLabelText("Employee #"), {
      target: { value: "MET-3" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save employment" }));
    await waitFor(() => expect(bodies).toHaveLength(2));
    // Only the field this admin edited is sent. The position, department and status
    // another admin set are left alone.
    expect(bodies[1]).toEqual({ employment: { employee_number: "MET-3" } });
    expect(screen.queryByText(CONFIRM_TITLE)).not.toBeInTheDocument();
  });

  it("hides the Status select before the record exists: a new record starts Active", async () => {
    server.use(noRecord());
    renderDialog();
    await screen.findByRole("button", { name: "Assign to department" });
    expect(screen.queryByLabelText("Status")).not.toBeInTheDocument();
    expect(
      screen.getByText("Active. A new record always starts Active.")
    ).toBeInTheDocument();
  });

  it("requires an employee number in create mode and sends nothing without one", async () => {
    const errorToast = vi.spyOn(toast, "error");
    const posted: unknown[] = [];
    server.use(
      noRecord(),
      http.post(`${BASE}/api/v1/hr/employment/u-1`, async ({ request }) => {
        posted.push(await request.json());
        return HttpResponse.json({}, { status: 201 });
      })
    );
    renderDialog();
    const assignBtn = await screen.findByRole("button", {
      name: "Assign to department",
    });
    fireEvent.change(screen.getByLabelText("Department"), {
      target: { value: "dept_met" },
    });
    fireEvent.change(screen.getByLabelText("Employee #"), {
      target: { value: "   " },
    });
    fireEvent.click(assignBtn);
    await waitFor(() =>
      expect(errorToast).toHaveBeenCalledWith(
        "Employee number is required to assign a department"
      )
    );
    expect(posted).toHaveLength(0);
    errorToast.mockRestore();
  });

  it("says when the record changed elsewhere and loads the latest values on request", async () => {
    let getCount = 0;
    server.use(
      http.get(`${BASE}/api/v1/hr/employment/u-1`, () => {
        getCount += 1;
        return HttpResponse.json(
          getCount === 1 ? RECORD : { ...RECORD, position: "Senior Observer" }
        );
      })
    );
    const { queryClient } = renderDialog();
    fireEvent.change(await screen.findByLabelText("Employee #"), {
      target: { value: "MET-2" },
    });
    expect(
      screen.queryByText(CHANGED_ELSEWHERE_NOTICE)
    ).not.toBeInTheDocument();

    // Another admin saves; this dialog refetches without saving anything.
    await act(() => queryClient.invalidateQueries());
    expect(
      await screen.findByText(CHANGED_ELSEWHERE_NOTICE)
    ).toBeInTheDocument();
    // Nothing on screen changes until the admin asks.
    expect(screen.getByLabelText("Position")).toHaveValue("Observer");
    expect(screen.getByLabelText("Employee #")).toHaveValue("MET-2");
    // A last day that is typed only in part goes with the other edits.
    const lastDay = screen.getByLabelText("Last day of employment");
    Object.defineProperty(lastDay, "validity", {
      configurable: true,
      value: { badInput: true },
    });
    fireEvent.blur(lastDay);
    expect(lastDay).toHaveAttribute("aria-invalid", "true");

    fireEvent.click(screen.getByRole("button", { name: "Load latest values" }));
    expect(lastDay).not.toHaveAttribute("aria-invalid", "true");
    await waitFor(() =>
      expect(screen.getByLabelText("Position")).toHaveValue("Senior Observer")
    );
    expect(screen.getByLabelText("Employee #")).toHaveValue("MET-1");
    expect(
      screen.queryByText(CHANGED_ELSEWHERE_NOTICE)
    ).not.toBeInTheDocument();
    // The button is gone, so keyboard focus moves to the first field, not the page.
    expect(screen.getByLabelText("Department")).toHaveFocus();
  });

  it("does not report this form's own save as a change made elsewhere", async () => {
    const successToast = vi.spyOn(toast, "success");
    let record = { ...RECORD };
    server.use(
      http.get(`${BASE}/api/v1/hr/employment/u-1`, () =>
        HttpResponse.json(record)
      ),
      http.patch(`${BASE}/api/v1/hr/employment/u-1`, async ({ request }) => {
        const body = (await request.json()) as {
          employment: Partial<typeof RECORD>;
        };
        record = { ...record, ...body.employment };
        return HttpResponse.json({}, { status: 200 });
      })
    );
    renderDialog();
    fireEvent.change(await screen.findByLabelText("Employee #"), {
      target: { value: "MET-2" },
    });
    // Watch every render: the stale cached record before the refetch must not
    // flash the notice either.
    const watch = watchForNotice();
    fireEvent.click(screen.getByRole("button", { name: "Save employment" }));
    await waitFor(() => expect(successToast).toHaveBeenCalled());
    await settle();
    expect(watch.stop()).toBe(false);
    expect(
      screen.queryByText(CHANGED_ELSEWHERE_NOTICE)
    ).not.toBeInTheDocument();
    successToast.mockRestore();
  });

  it("does not report a successful create as a change made elsewhere", async () => {
    const successToast = vi.spyOn(toast, "success");
    let record: Record<string, unknown> | null = null;
    server.use(
      http.get(`${BASE}/api/v1/hr/employment/u-1`, () =>
        record
          ? HttpResponse.json(record)
          : new HttpResponse(null, { status: 404 })
      ),
      http.post(`${BASE}/api/v1/hr/employment/u-1`, async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        record = { ...RECORD, ...body, status: "ACTIVE", end_date: null };
        return HttpResponse.json(record, { status: 201 });
      })
    );
    renderDialog();
    const assignBtn = await screen.findByRole("button", {
      name: "Assign to department",
    });
    fireEvent.change(screen.getByLabelText("Employee #"), {
      target: { value: "MET-9" },
    });
    fireEvent.change(screen.getByLabelText("Position"), {
      target: { value: "Forecaster" },
    });
    const watch = watchForNotice();
    fireEvent.click(assignBtn);
    await waitFor(() => expect(successToast).toHaveBeenCalled());
    // The refetch brings the new record and the form switches to edit mode.
    expect(
      await screen.findByRole("button", { name: "Save employment" })
    ).toBeInTheDocument();
    await settle();
    expect(watch.stop()).toBe(false);
    expect(
      screen.queryByText(CHANGED_ELSEWHERE_NOTICE)
    ).not.toBeInTheDocument();
    successToast.mockRestore();
  });

  it("sends one save when Save employment is clicked twice quickly", async () => {
    const bodies: unknown[] = [];
    server.use(recordWith({}), patchRecord(bodies));
    renderDialog();
    fireEvent.change(await screen.findByLabelText("Employee #"), {
      target: { value: "MET-2" },
    });
    const saveBtn = screen.getByRole("button", { name: "Save employment" });
    fireEvent.click(saveBtn);
    fireEvent.click(saveBtn);
    await waitFor(() => expect(bodies).toHaveLength(1));
    // Let any second request arrive before checking there was none.
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(bodies).toHaveLength(1);
  });

  it("sends one save when Confirm and save is clicked twice quickly", async () => {
    const bodies: unknown[] = [];
    server.use(recordWith({}), patchRecord(bodies));
    renderDialog();
    fireEvent.change(await screen.findByLabelText("Status"), {
      target: { value: "INACTIVE" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save employment" }));
    const confirm = screen.getByRole("button", { name: "Confirm and save" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await waitFor(() => expect(bodies).toHaveLength(1));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(bodies).toEqual([{ employment: { status: "INACTIVE" } }]);
  });

  it("Escape closes only the confirmation, keeps the draft and returns focus to Save", async () => {
    const bodies: unknown[] = [];
    server.use(recordWith({}), patchRecord(bodies));
    renderDialog();
    fireEvent.change(await screen.findByLabelText("Status"), {
      target: { value: "TERMINATED" },
    });
    const saveBtn = screen.getByRole("button", { name: "Save employment" });
    saveBtn.focus();
    fireEvent.click(saveBtn);
    expect(screen.getByText(CONFIRM_TITLE)).toBeInTheDocument();
    // Focus starts on the safe choice inside the confirmation.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Go back" })).toHaveFocus()
    );

    fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByText(CONFIRM_TITLE)).not.toBeInTheDocument()
    );
    // The user dialog stays open with the edit intact, and nothing was sent.
    expect(screen.getByLabelText("Status")).toHaveValue("TERMINATED");
    expect(bodies).toHaveLength(0);
    await waitFor(() => expect(saveBtn).toHaveFocus());
  });

  it("says there is nothing to save and sends nothing when no field changed", async () => {
    const bodies: unknown[] = [];
    server.use(recordWith({}), patchRecord(bodies));
    renderDialog();
    fireEvent.click(
      await screen.findByRole("button", { name: "Save employment" })
    );
    expect(screen.getByRole("status")).toHaveTextContent("No changes to save");
    expect(bodies).toHaveLength(0);
  });
});

/** Title of the AlertDialog that names the person before a change that ends roles. */
const CONFIRM_TITLE = "Confirm change for Alder Example01";

const RECORD = {
  id: "e-1",
  user_id: "u-1",
  organisation_id: "gaa",
  employee_number: "MET-1",
  department_id: "dept_met",
  position: "Observer",
  employment_type: "FULL_TIME",
  status: "ACTIVE",
  start_date: "2020-01-01",
  end_date: null,
};

/** Captures each PATCH body and answers with `status` (or 200 when none is given). */
function patchRecord(
  bodies: unknown[],
  response: { status: number; body?: unknown } | null = null
) {
  return http.patch(`${BASE}/api/v1/hr/employment/u-1`, async ({ request }) => {
    bodies.push(await request.json());
    if (!response) return HttpResponse.json({}, { status: 200 });
    return HttpResponse.json(response.body ?? {}, { status: response.status });
  });
}

function recordWith(overrides: Record<string, unknown>) {
  return http.get(`${BASE}/api/v1/hr/employment/u-1`, () =>
    HttpResponse.json({ ...RECORD, ...overrides })
  );
}

describe("ManageUserDialog — last day of employment", () => {
  beforeEach(() => {
    vi.mocked(reportError).mockClear();
  });

  it("shows the last day field with its plain explanation", async () => {
    server.use(recordWith({}));
    renderDialog();
    expect(
      await screen.findByLabelText("Last day of employment")
    ).toBeInTheDocument();
    expect(screen.getByText(END_DATE_EXPLANATION)).toBeInTheDocument();
  });

  it("shows an empty state, not a missing field, before the record exists", async () => {
    server.use(
      http.get(
        `${BASE}/api/v1/hr/employment/u-1`,
        () => new HttpResponse(null, { status: 404 })
      )
    );
    renderDialog();
    expect(
      await screen.findByText(
        "A last day can be recorded once the employment record is saved."
      )
    ).toBeInTheDocument();
    expect(
      screen.queryByLabelText("Last day of employment")
    ).not.toBeInTheDocument();
  });

  it("rejects a last day before the start date and will not save it", async () => {
    const bodies: unknown[] = [];
    server.use(recordWith({}), patchRecord(bodies));
    renderDialog();
    const input = await screen.findByLabelText("Last day of employment");
    fireEvent.change(input, { target: { value: "2019-12-31" } });
    expect(
      screen.getByText(
        "The last day cannot be before the start date (1 Jan 2020)."
      )
    ).toBeInTheDocument();
    // Save is disabled while the date is invalid, so nothing is sent or lost silently.
    expect(
      screen.getByRole("button", { name: "Save employment" })
    ).toBeDisabled();
    expect(bodies).toHaveLength(0);
    // The field points at the explanation and the error, so a screen reader announces why.
    const message = screen.getByText(
      "The last day cannot be before the start date (1 Jan 2020)."
    );
    expect(message).toHaveAttribute("id", "mu-end-error");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input.getAttribute("aria-describedby")).toContain("mu-end-error");
    expect(input.getAttribute("aria-describedby")).toContain("mu-end-help");
  });

  it("asks for confirmation before a last day today, and saves only after confirming", async () => {
    const today = grenadaToday();
    const bodies: unknown[] = [];
    server.use(recordWith({}), patchRecord(bodies));
    renderDialog();
    fireEvent.change(await screen.findByLabelText("Last day of employment"), {
      target: { value: today },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save employment" }));

    expect(screen.getByText(CONFIRM_TITLE)).toBeInTheDocument();
    expect(
      screen.getByText(
        "Last day is today. Access to everything except basic staff self-service stops at midnight tonight."
      )
    ).toBeInTheDocument();
    expect(bodies).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Go back" }));
    expect(bodies).toHaveLength(0);
    expect(
      screen.getByRole("button", { name: "Save employment" })
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Save employment" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm and save" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toEqual({ employment: { end_date: today } });
  });

  it("does not ask for confirmation for a future last day", async () => {
    const bodies: unknown[] = [];
    server.use(recordWith({}), patchRecord(bodies));
    renderDialog();
    fireEvent.change(await screen.findByLabelText("Last day of employment"), {
      target: { value: "2099-11-15" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save employment" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(
      (bodies[0] as { employment: { end_date: string } }).employment.end_date
    ).toBe("2099-11-15");
    expect(screen.queryByText(CONFIRM_TITLE)).not.toBeInTheDocument();
  });

  it("clears a last day and sends null only because it changed", async () => {
    const bodies: unknown[] = [];
    server.use(recordWith({ end_date: "2099-11-15" }), patchRecord(bodies));
    renderDialog();
    fireEvent.click(
      await screen.findByRole("button", { name: "Clear last day" })
    );
    fireEvent.click(screen.getByRole("button", { name: "Save employment" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(
      (bodies[0] as { employment: Record<string, unknown> }).employment
    ).toHaveProperty("end_date", null);
    expect(screen.queryByText(CONFIRM_TITLE)).not.toBeInTheDocument();
  });

  it("does not send the last day when it was not changed", async () => {
    const bodies: unknown[] = [];
    server.use(recordWith({ end_date: "2099-11-15" }), patchRecord(bodies));
    renderDialog();
    fireEvent.change(await screen.findByLabelText("Status"), {
      target: { value: "INACTIVE" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save employment" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm and save" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect((bodies[0] as { employment: object }).employment).not.toHaveProperty(
      "end_date"
    );
  });

  it("shows the API's 403 reason on the form when an end date change is refused", async () => {
    server.use(
      recordWith({}),
      patchRecord([], {
        status: 403,
        body: {
          detail:
            "Changing an end date on someone who holds organisation-wide roles needs organisation-wide HR employment authority",
        },
      })
    );
    renderDialog();
    fireEvent.change(await screen.findByLabelText("Last day of employment"), {
      target: { value: "2099-11-15" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save employment" }));
    expect(
      await screen.findByText(
        "Changing an end date on someone who holds organisation-wide roles needs organisation-wide HR employment authority. Nothing was saved."
      )
    ).toBeInTheDocument();
    expect(reportError).not.toHaveBeenCalled();
  });

  it("shows the API's 400 reason when a passed last day blocks reinstating", async () => {
    server.use(
      recordWith({ status: "INACTIVE", end_date: "2020-06-01" }),
      patchRecord([], {
        status: 400,
        body: {
          detail: "Clear or move the end date before reinstating employment",
        },
      })
    );
    renderDialog();
    fireEvent.change(await screen.findByLabelText("Status"), {
      target: { value: "ACTIVE" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save employment" }));
    expect(
      await screen.findByText(
        "Clear or move the end date before reinstating employment. Nothing was saved."
      )
    ).toBeInTheDocument();
  });

  it("shows the API's 403 reason when a transfer is refused, after confirming", async () => {
    server.use(
      recordWith({}),
      patchRecord([], {
        status: 403,
        body: {
          detail:
            "Transferring someone who holds organisation-wide roles needs organisation-wide HR employment authority",
        },
      })
    );
    renderDialog();
    fireEvent.change(await screen.findByLabelText("Department"), {
      target: { value: "dept_admin" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save employment" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm and save" }));
    expect(
      await screen.findByText(
        "Transferring someone who holds organisation-wide roles needs organisation-wide HR employment authority. Nothing was saved."
      )
    ).toBeInTheDocument();
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports an unexpected failure and shows a plain fallback", async () => {
    server.use(
      recordWith({}),
      patchRecord([], { status: 500, body: { detail: "boom" } })
    );
    renderDialog();
    fireEvent.change(await screen.findByLabelText("Position"), {
      target: { value: "Forecaster" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save employment" }));
    expect(
      await screen.findByText(
        "It is not known whether this was saved: something went wrong. Check the record before you try again."
      )
    ).toBeInTheDocument();
    expect(reportError).toHaveBeenCalledWith(
      expect.anything(),
      "hr-employment"
    );
  });

  it("offers the stored record when the answer of a save is missing", async () => {
    let position = "Observer";
    server.use(
      http.get(`${BASE}/api/v1/hr/employment/u-1`, () =>
        HttpResponse.json({ ...RECORD, position })
      ),
      http.patch(`${BASE}/api/v1/hr/employment/u-1`, () => {
        // Stored all the same.
        position = "Forecaster";
        return new HttpResponse(null, { status: 502 });
      })
    );
    renderDialog();
    const field = await screen.findByLabelText("Position");
    fireEvent.change(field, { target: { value: "Senior forecaster" } });
    fireEvent.click(screen.getByRole("button", { name: "Save employment" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Load latest values" })
    );
    await waitFor(() =>
      expect(screen.getByLabelText("Position")).toHaveValue("Forecaster")
    );
  });

  it("warns about a department transfer before saving and sends it only after confirming", async () => {
    const bodies: unknown[] = [];
    server.use(recordWith({}), patchRecord(bodies));
    renderDialog();
    fireEvent.change(await screen.findByLabelText("Department"), {
      target: { value: "dept_admin" },
    });
    expect(screen.getByText(DEPARTMENT_TRANSFER_WARNING)).toBeInTheDocument();
    expect(bodies).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Save employment" }));
    expect(
      screen.getAllByText(DEPARTMENT_TRANSFER_WARNING).length
    ).toBeGreaterThan(0);
    expect(bodies).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Confirm and save" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(
      (bodies[0] as { employment: { department_id: string } }).employment
        .department_id
    ).toBe("dept_admin");
  });

  it("says after a move that the old grade was cleared and where the new one is chosen", async () => {
    const bodies: unknown[] = [];
    server.use(recordWith({}), patchRecord(bodies));
    renderDialog();
    expect(screen.queryByText(MOVED_GRADE_NOTICE, { exact: false })).toBeNull();
    fireEvent.change(await screen.findByLabelText("Department"), {
      target: { value: "dept_admin" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save employment" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm and save" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    const note = await screen.findByText(MOVED_GRADE_NOTICE, { exact: false });
    expect(note).toHaveTextContent("HR Setup");
    expect(
      within(note).getByRole("link", { name: "HR Setup" })
    ).toHaveAttribute("href", "/hr-setup");
  });

  it("says nothing about a grade when the save does not move the person", async () => {
    const bodies: unknown[] = [];
    server.use(recordWith({}), patchRecord(bodies));
    renderDialog();
    fireEvent.change(await screen.findByLabelText("Employee #"), {
      target: { value: "MET-77" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save employment" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(screen.queryByText(MOVED_GRADE_NOTICE, { exact: false })).toBeNull();
  });
});

describe("CMS access", () => {
  it("grants, changes and removes explicit access", async () => {
    const updates: unknown[] = [];
    server.use(
      http.get(
        `${BASE}/api/v1/hr/employment/u-1`,
        () => new HttpResponse(null, { status: 404 })
      ),
      http.patch(`${BASE}/api/v1/auth/users/u-1`, async ({ request }) => {
        const body = (await request.json()) as Partial<UserPublic>;
        updates.push(body);
        storedUser = { ...USER, ...body };
        return HttpResponse.json(storedUser);
      })
    );
    // The person on the screen stays as it was, like after "New account without email".
    renderDialog();
    for (const value of ["writer", "publisher", "none"]) {
      fireEvent.change(screen.getByRole("combobox", { name: "CMS access" }), {
        target: { value },
      });
      fireEvent.click(screen.getByRole("button", { name: "Save CMS access" }));
      await waitFor(() =>
        expect(updates).toContainEqual({ cms_access: value })
      );
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "Save CMS access" })
        ).not.toBeDisabled()
      );
    }
  });
  it("gives access to Grenada Signal on its own, and only while that is open", async () => {
    const updates: unknown[] = [];
    server.use(
      http.patch(`${BASE}/api/v1/auth/users/u-1`, async ({ request }) => {
        const body = (await request.json()) as Partial<UserPublic>;
        updates.push(body);
        storedUser = { ...storedUser, ...body };
        return HttpResponse.json(storedUser);
      })
    );
    const { unmount } = renderDialog();
    expect(
      screen.queryByRole("combobox", { name: "Signal access" })
    ).toBeNull();
    unmount();

    renderDialog(ROLES, USER, true);
    const weather = screen.getByRole("combobox", { name: "CMS access" });
    fireEvent.change(screen.getByRole("combobox", { name: "Signal access" }), {
      target: { value: "writer" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save Signal access" }));
    await waitFor(() =>
      expect(updates).toEqual([{ cms_signal_access: "writer" }])
    );
    expect(weather).toHaveValue("none");
    expect(storedUser.cms_access ?? "none").toBe("none");
  });
  it("hides access controls from non-administrators", () => {
    actor.is_superuser = false;
    server.use(
      http.get(
        `${BASE}/api/v1/hr/employment/u-1`,
        () => new HttpResponse(null, { status: 404 })
      )
    );
    renderDialog();
    expect(
      screen.queryByRole("button", { name: "Save CMS access" })
    ).toBeNull();
  });
});

describe("superuser status", () => {
  // ADR-0059 rule 1: superuser status is granted by invitation and removed through
  // the API only, so the admin app offers no control that changes it.
  it("offers no control that grants or removes superuser status", () => {
    server.use(
      http.get(
        `${BASE}/api/v1/hr/employment/u-1`,
        () => new HttpResponse(null, { status: 404 })
      )
    );
    renderDialog();
    for (const role of ["button", "checkbox", "switch", "combobox"] as const) {
      expect(screen.queryByRole(role, { name: SUPERUSER_NAME })).toBeNull();
    }
  });

  it("never sends is_superuser when it changes account status", async () => {
    const bodies: unknown[] = [];
    server.use(
      http.get(
        `${BASE}/api/v1/hr/employment/u-1`,
        () => new HttpResponse(null, { status: 404 })
      ),
      http.patch(`${BASE}/api/v1/auth/users/u-1`, async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json(USER);
      })
    );
    renderDialog();
    fireEvent.click(screen.getByRole("button", { name: "Deactivate account" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toEqual({ is_active: false });
  });

  it("says that the owner deleted the account, and keeps the authenticator", async () => {
    const bodies: unknown[] = [];
    server.use(
      http.patch(`${BASE}/api/v1/auth/users/u-1`, async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json(USER);
      })
    );
    renderDialog(ROLES, {
      ...USER,
      closed_until: "2027-01-30T01:00:00Z",
      closure_id: "c-1",
      is_active: false,
    });
    expect(
      screen.getByText("The owner deleted this account.")
    ).toBeInTheDocument();
    // Grenada's date, not UTC's.
    expect(screen.getByText(CLOSED_UNTIL)).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Restore closed account" })
    );
    await waitFor(() =>
      expect(bodies).toEqual([{ is_active: true, restore_closure_id: "c-1" }])
    );
  });

  it("offers no reactivation for an account that was deleted for good", () => {
    renderDialog(ROLES, {
      ...USER,
      email: "deleted-0f3a@example.com",
      is_active: false,
      username: "deleted-0f3a",
    });
    expect(
      screen.queryByRole("button", { name: "Reactivate account" })
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(
        "This account was deleted for good and cannot be opened again."
      )
    ).toBeInTheDocument();
  });

  it("offers plain reactivation for an account that was switched off", () => {
    renderDialog(ROLES, { ...USER, closed_until: null, is_active: false });
    expect(
      screen.getByRole("button", { name: "Reactivate account" })
    ).toBeInTheDocument();
    expect(
      screen.queryByText("The owner deleted this account.")
    ).not.toBeInTheDocument();
  });
});

describe("ManageUserDialog — width and layout", () => {
  it("is full width on phones with a small margin, and wide and scrollable on desktop", async () => {
    renderDialog();
    await screen.findByText("Department & employment");
    const content = document.querySelector<HTMLElement>(
      '[data-slot="dialog-content"]'
    );
    expect(content).not.toBeNull();
    const classes = content?.className.split(CLASS_SEPARATOR) ?? [];
    expect(classes).toContain("max-w-[calc(100vw-1rem)]");
    expect(classes).toContain("sm:max-w-4xl");
    expect(classes).toContain("max-h-[90dvh]");
    expect(classes).toContain("overflow-y-auto");
    // The primitive's own desktop cap (sm:max-w-sm) must not win.
    expect(classes).not.toContain("sm:max-w-sm");
  });

  it("lays the sections out in two columns from md up, one column on phones, in reading order", async () => {
    renderDialog();
    await screen.findByText("Department & employment");
    const grid = document.querySelector<HTMLElement>(
      '[data-slot="manage-user-sections"]'
    );
    expect(grid).not.toBeNull();
    expect(grid?.className).toContain("grid");
    expect(grid?.className).toContain("md:grid-cols-2");
    expect(grid?.className).not.toMatch(BARE_GRID_COLS_TWO);

    const cells = Array.from(grid?.children ?? []);
    // Account setup, CMS access, employment, roles, then the footer row.
    // Employment comes before roles: a role needs a department record first.
    expect(cells).toHaveLength(5);
    expect(cells[2]).toHaveTextContent("Department & employment");
    expect(cells[3]).toHaveAttribute("data-slot", "manage-user-roles");
    expect(cells[3]).toHaveTextContent("Roles");
    expect(cells[4]?.className).toContain("md:col-span-2");
  });

  it("keeps the roles and employment sections when empty instead of hiding them", async () => {
    renderDialog();
    await screen.findByText("Department & employment");
    expect(await screen.findByText("No roles assigned.")).toBeInTheDocument();
    expect(screen.getByText("Roles")).toBeInTheDocument();
  });
});

describe("ManageUserDialog — assigning roles", () => {
  beforeEach(() => {
    vi.mocked(reportError).mockClear();
  });

  it("says a department is needed first, and why Assign is greyed out, when there is no employment record", async () => {
    server.use(noRecord());
    renderDialog();
    expect(await screen.findByText(NO_EMPLOYMENT_NOTICE)).toBeInTheDocument();
    const assign = screen.getByRole("button", { name: "Assign" });
    expect(assign).toBeDisabled();
    expect(assign).toHaveAccessibleDescription(
      "Add a department record first, then assign a role."
    );
  });

  it("explains that a role must be chosen before Assign works", async () => {
    server.use(
      http.get(`${BASE}/api/v1/hr/employment/u-1`, () =>
        HttpResponse.json({
          id: "e-1",
          user_id: "u-1",
          organisation_id: "gaa",
          employee_number: "MET-9",
          department_id: "dept_met",
          status: "ACTIVE",
        })
      )
    );
    renderDialog();
    expect(
      await screen.findByText("Choose a role to enable Assign.")
    ).toBeInTheDocument();
    expect(screen.queryByText(NO_EMPLOYMENT_NOTICE)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "staff" }));
    expect(screen.getByRole("button", { name: "Assign" })).toBeEnabled();
    expect(
      screen.queryByText("Choose a role to enable Assign.")
    ).not.toBeInTheDocument();
  });

  const withEmployment = () =>
    http.get(`${BASE}/api/v1/hr/employment/u-1`, () =>
      HttpResponse.json({
        id: "e-1",
        user_id: "u-1",
        organisation_id: "gaa",
        employee_number: "MET-9",
        department_id: "dept_met",
        status: "ACTIVE",
      })
    );

  async function assignStaff() {
    await screen.findByText("Choose a role to enable Assign.");
    fireEvent.click(screen.getByRole("checkbox", { name: "staff" }));
    fireEvent.click(await readyAssign());
  }

  it("keeps the API's reason on screen, once, when the assignment is refused", async () => {
    const errorToast = vi.spyOn(toast, "error");
    server.use(
      withEmployment(),
      http.post(`${BASE}/api/v1/auth/role-assignments`, () =>
        HttpResponse.json(
          {
            detail:
              "Place the target in this employer before assigning HR access",
          },
          { status: 400 }
        )
      )
    );
    renderDialog();
    await assignStaff();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "staff was not assigned: Place the target in this employer before assigning HR access"
    );
    // The inline alert is the only announcement; a toast would repeat it.
    expect(errorToast).not.toHaveBeenCalled();
    expect(reportError).not.toHaveBeenCalled();
    errorToast.mockRestore();
  });

  it("asks for the authenticator code when an assignment needs step-up, then assigns once verified (#4203)", async () => {
    const errorToast = vi.spyOn(toast, "error");
    const successToast = vi.spyOn(toast, "success");
    let posts = 0;
    server.use(
      withEmployment(),
      http.post(`${BASE}/api/v1/auth/role-assignments`, () => {
        posts += 1;
        return posts === 1
          ? HttpResponse.json(
              { detail: "Step-up required", code: "step_up_required" },
              { status: 403 }
            )
          : HttpResponse.json({ id: "a-1" }, { status: 201 });
      }),
      http.post(`${BASE}/api/v1/auth/sessions/me/step-up`, () =>
        HttpResponse.json({ step_up_verified_at: "2026-12-17T10:00:00Z" })
      )
    );
    renderDialog();
    await assignStaff();

    fireEvent.change(await screen.findByLabelText("Authenticator code"), {
      target: { value: "123456" },
    });
    expect(screen.queryByText(NOT_ASSIGNED)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
    await waitFor(() =>
      expect(successToast).toHaveBeenCalledWith("Assigned staff to jcharles")
    );
    expect(posts).toBe(2);
    expect(errorToast).not.toHaveBeenCalled();
    expect(reportError).not.toHaveBeenCalled();
    errorToast.mockRestore();
    successToast.mockRestore();
  });

  it("reports an unexpected failure and shows a plain message", async () => {
    server.use(
      withEmployment(),
      http.post(
        `${BASE}/api/v1/auth/role-assignments`,
        () => new HttpResponse(null, { status: 500 })
      )
    );
    renderDialog();
    await assignStaff();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "It is not known whether staff was assigned: something went wrong. Check the person's roles before you try again."
    );
    expect(reportError).toHaveBeenCalledWith(
      expect.anything(),
      "hr-role-assign"
    );
  });

  it("clears the refusal when the selection changes", async () => {
    server.use(
      withEmployment(),
      http.post(`${BASE}/api/v1/auth/role-assignments`, () =>
        HttpResponse.json({ detail: "Nope" }, { status: 400 })
      )
    );
    renderDialog();
    await assignStaff();
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("checkbox", { name: "staff" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

const MANY_ROLES: RolePublic[] = [
  ...ROLES,
  {
    id: "r-manager",
    name: "manager",
    description: "",
    created_at: "2026-01-01T00:00:00+0000",
    updated_at: "2026-01-01T00:00:00+0000",
  },
  {
    id: "r-guide",
    name: "guide",
    description: "",
    created_at: "2026-01-01T00:00:00+0000",
    updated_at: "2026-01-01T00:00:00+0000",
  },
];
const ASSIGN_URL = `${BASE}/api/v1/auth/role-assignments`;

describe("ManageUserDialog — assigning several roles at once", () => {
  const withEmployment = () =>
    http.get(`${BASE}/api/v1/hr/employment/u-1`, () =>
      HttpResponse.json({
        id: "e-1",
        user_id: "u-1",
        organisation_id: "gaa",
        employee_number: "MET-9",
        department_id: "dept_met",
        status: "ACTIVE",
      })
    );

  beforeEach(() => {
    vi.mocked(reportError).mockClear();
  });

  it("keeps Assign disabled until at least one role is ticked", async () => {
    server.use(withEmployment());
    renderDialog(MANY_ROLES);
    const assign = await screen.findByRole("button", { name: "Assign" });
    expect(assign).toBeDisabled();
    expect(
      await screen.findByText("Choose a role to enable Assign.")
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "staff" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "guide" }));
    expect(assign).toBeEnabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "staff" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "guide" }));
    expect(assign).toBeDisabled();
  });

  it("assigns every ticked role, one request each, and reports the full success once as a toast", async () => {
    const posted: unknown[] = [];
    const successToast = vi.spyOn(toast, "success");
    server.use(
      withEmployment(),
      http.post(ASSIGN_URL, async ({ request }) => {
        posted.push(await request.json());
        return HttpResponse.json({}, { status: 201 });
      })
    );
    renderDialog(MANY_ROLES);
    fireEvent.click(await screen.findByRole("checkbox", { name: "staff" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "manager" }));
    fireEvent.click(await readyAssign());

    await waitFor(() => expect(successToast).toHaveBeenCalledTimes(1));
    expect(successToast).toHaveBeenCalledWith(
      "Assigned staff, manager to jcharles"
    );
    // No inline copy on full success: the toast is the single result.
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    successToast.mockRestore();
    expect(posted).toHaveLength(2);
    expect(posted).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ user_id: "u-1", role_id: "r-staff" }),
        expect.objectContaining({ user_id: "u-1", role_id: "r-manager" }),
      ])
    );
    // Assigned roles leave the selection, so Assign is greyed out again.
    expect(screen.getByRole("button", { name: "Assign" })).toBeDisabled();
  });

  it("shows the refusal and the successes together, and keeps only the refused role ticked", async () => {
    server.use(
      withEmployment(),
      http.post(ASSIGN_URL, async ({ request }) => {
        const body = (await request.json()) as { role_id: string };
        if (body.role_id === "r-manager") {
          return HttpResponse.json(
            { detail: "Only a system administrator can appoint managers" },
            { status: 403 }
          );
        }
        return HttpResponse.json({}, { status: 201 });
      })
    );
    renderDialog(MANY_ROLES);
    fireEvent.click(await screen.findByRole("checkbox", { name: "staff" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "manager" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "guide" }));
    fireEvent.click(await readyAssign());

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "manager was not assigned: Only a system administrator can appoint managers"
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Assigned: staff, guide."
    );
    expect(screen.getByRole("checkbox", { name: "manager" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "staff" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "guide" })).not.toBeChecked();
    expect(reportError).not.toHaveBeenCalled();
  });

  it("sends the same scope fields with every role in the batch", async () => {
    const posted: unknown[] = [];
    server.use(
      withEmployment(),
      http.post(ASSIGN_URL, async ({ request }) => {
        posted.push(await request.json());
        return HttpResponse.json({}, { status: 201 });
      })
    );
    renderDialog(MANY_ROLES);
    fireEvent.click(await screen.findByRole("checkbox", { name: "staff" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "guide" }));
    fireEvent.click(await readyAssign());
    await waitFor(() => expect(posted).toHaveLength(2));
    for (const body of posted) {
      expect(body).toEqual(
        expect.objectContaining({
          organisation_id: "gaa",
          scope: "SELF",
          department_id: null,
          effective_to: null,
        })
      );
    }
  });

  it("shows the results before the list refresh finishes, and keeps them if the refresh fails", async () => {
    server.use(
      withEmployment(),
      http.post(ASSIGN_URL, async ({ request }) => {
        const body = (await request.json()) as { role_id: string };
        if (body.role_id === "r-manager") {
          return HttpResponse.json({ detail: "Nope" }, { status: 403 });
        }
        return HttpResponse.json({}, { status: 201 });
      })
    );
    const { queryClient } = renderDialog(MANY_ROLES);
    const refresh = vi
      .spyOn(queryClient, "invalidateQueries")
      .mockReturnValue(new Promise<void>(() => undefined));
    fireEvent.click(await screen.findByRole("checkbox", { name: "staff" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "manager" }));
    fireEvent.click(await readyAssign());

    // The refresh never resolves, yet the outcome is already on screen and
    // the assigned role has left the selection.
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Assigned: staff."
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "manager was not assigned: Nope"
    );
    expect(screen.getByRole("checkbox", { name: "staff" })).not.toBeChecked();
    expect(refresh).toHaveBeenCalled();
    refresh.mockRestore();
  });

  it("reports a failed list refresh and still shows the per-role results", async () => {
    server.use(
      withEmployment(),
      http.post(ASSIGN_URL, async ({ request }) => {
        const body = (await request.json()) as { role_id: string };
        if (body.role_id === "r-manager") {
          return HttpResponse.json({ detail: "Nope" }, { status: 403 });
        }
        return HttpResponse.json({}, { status: 201 });
      })
    );
    const { queryClient } = renderDialog(MANY_ROLES);
    vi.spyOn(queryClient, "invalidateQueries").mockRejectedValue(
      new Error("refresh failed")
    );
    fireEvent.click(await screen.findByRole("checkbox", { name: "staff" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "manager" }));
    fireEvent.click(await readyAssign());

    await waitFor(() =>
      expect(reportError).toHaveBeenCalledWith(
        expect.anything(),
        "hr-role-assign-refresh"
      )
    );
    expect(screen.getByRole("status")).toHaveTextContent("Assigned: staff.");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "manager was not assigned: Nope"
    );
  });

  it("clears the selection when the dialog closes or the user changes", async () => {
    server.use(
      http.get(`${BASE}/api/v1/hr/employment/:userId`, () =>
        HttpResponse.json({
          id: "e-1",
          user_id: "u-1",
          organisation_id: "gaa",
          employee_number: "MET-9",
          department_id: "dept_met",
          status: "ACTIVE",
        })
      )
    );
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const tree = (open: boolean, person: UserPublic) => (
      <QueryClientProvider client={client}>
        <ManageUserDialog open={open} roles={MANY_ROLES} user={person} />
      </QueryClientProvider>
    );
    const view = render(tree(true, USER));
    fireEvent.click(await screen.findByRole("checkbox", { name: "staff" }));
    expect(screen.getByRole("checkbox", { name: "staff" })).toBeChecked();

    const other = { ...USER, id: "u-2", username: "other" };
    view.rerender(tree(true, other));
    expect(
      await screen.findByRole("checkbox", { name: "staff" })
    ).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Assign" })).toBeDisabled();

    fireEvent.click(screen.getByRole("checkbox", { name: "staff" }));
    view.rerender(tree(false, other));
    view.rerender(tree(true, other));
    expect(
      await screen.findByRole("checkbox", { name: "staff" })
    ).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Assign" })).toBeDisabled();
  });

  it("does not offer or send a role the person already holds", async () => {
    server.use(
      withEmployment(),
      http.get(`${BASE}/api/v1/auth/role-assignments`, () =>
        HttpResponse.json({
          data: [
            {
              id: "a-1",
              user_id: "u-1",
              role_id: "r-staff",
              scope: "SELF",
              is_effective: true,
            },
          ],
          count: 1,
          page: 1,
          size: 100,
        })
      )
    );
    renderDialog(MANY_ROLES);
    expect(
      await screen.findByRole("checkbox", { name: "manager" })
    ).toBeInTheDocument();
    // Wait for the assignments response: until then staff is still listed.
    await waitFor(() =>
      expect(
        screen.queryByRole("checkbox", { name: "staff" })
      ).not.toBeInTheDocument()
    );
    expect(screen.getByRole("button", { name: "Assign" })).toBeDisabled();
  });
});

function holdResponse() {
  let answer: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  return { held, answer };
}

/** Manage with three roles, opened and closed from outside. */
function renderManage() {
  // Production counts a list as fresh for a minute (`lib/query-client.ts`).
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
  });
  const tree = (open: boolean) => (
    <QueryClientProvider client={client}>
      <ManageUserDialog open={open} roles={MANY_ROLES} user={USER} />
    </QueryClientProvider>
  );
  const view = render(tree(true));
  return { show: (open: boolean) => view.rerender(tree(open)) };
}

function codeAccepted() {
  return http.post(`${BASE}/api/v1/auth/sessions/me/step-up`, () =>
    HttpResponse.json({ step_up_verified_at: "2026-12-22T10:00:00Z" })
  );
}

function needsCode() {
  return HttpResponse.json(
    { detail: "Step-up required", code: "step_up_required" },
    { status: 403 }
  );
}

function verifyCode() {
  fireEvent.change(screen.getByLabelText("Authenticator code"), {
    target: { value: "123456" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
}

describe("ManageUserDialog — changes waiting for a code", () => {
  it.each(["cancel", "success", "failure"])(
    "locks the role choices until %s and keeps focus in Roles",
    async (outcome) => {
      const posts: unknown[] = [];
      server.use(
        recordWith({}),
        http.post(
          `${BASE}/api/v1/auth/role-assignments`,
          async ({ request }) => {
            posts.push(await request.json());
            if (posts.length === 1) return needsCode();
            return outcome === "failure"
              ? HttpResponse.json({ detail: "Refused" }, { status: 400 })
              : HttpResponse.json({ id: "a-1" }, { status: 201 });
          }
        ),
        http.post(`${BASE}/api/v1/auth/sessions/me/step-up`, () =>
          HttpResponse.json({ step_up_verified_at: "2026-12-22T10:00:00Z" })
        )
      );
      renderDialog();
      await screen.findByRole("button", { name: "Save employment" });
      const scope = screen.getByLabelText("Assignment scope");
      fireEvent.change(scope, { target: { value: "DEPARTMENT" } });
      const department = screen.getByLabelText("Assignment department");
      fireEvent.change(department, { target: { value: "dept_met" } });
      const expiry = screen.getByLabelText("Access expiry");
      fireEvent.change(expiry, { target: { value: "2027-01-01T12:00" } });
      const role = screen.getByRole("checkbox", { name: "staff" });
      fireEvent.click(role);
      const assign = await readyAssign();
      const deactivate = screen.getByRole("button", {
        name: "Deactivate account",
      });
      assign.focus();
      fireEvent.click(assign);

      const code = await screen.findByLabelText("Authenticator code");
      expect(code).toHaveFocus();
      expect(role).toBeChecked();
      expect(scope).toHaveValue("DEPARTMENT");
      expect(department).toHaveValue("dept_met");
      expect(expiry).toHaveValue("2027-01-01T12:00");
      for (const control of [scope, department, expiry, assign, deactivate]) {
        expect(control).toBeDisabled();
      }
      fireEvent.click(role);
      expect(role).toBeChecked();
      if (outcome === "cancel") {
        fireEvent.click(
          screen.getByRole("button", { name: "Cancel this change" })
        );
        expect(posts).toHaveLength(1);
      } else {
        verifyCode();
        await waitFor(() => expect(posts).toHaveLength(2));
        expect(posts[1]).toEqual(posts[0]);
      }
      await waitFor(() => expect(scope).toBeEnabled());
      expect(department).toBeEnabled();
      expect(expiry).toBeEnabled();
      expect(deactivate).toBeEnabled();
      expect(screen.getByRole("group", { name: "Roles to add" })).toHaveFocus();
      if (outcome === "success") fireEvent.click(role);
      expect(assign).toBeEnabled();
      fireEvent.click(role);
      expect(role).not.toBeChecked();
    }
  );

  it("keeps the lock while the retry runs, although the first batch ends later", async () => {
    const list = holdResponse();
    const retry = holdResponse();
    let lists = 0;
    let posts = 0;
    server.use(
      recordWith({}),
      http.get(ASSIGN_URL, async () => {
        lists += 1;
        // One look before each role, then the refresh: the first batch ends late.
        if (lists === 4) await list.held;
        return HttpResponse.json({ data: [], count: 0, page: 1, size: 100 });
      }),
      http.post(ASSIGN_URL, async () => {
        posts += 1;
        if (posts === 2) return needsCode();
        if (posts === 3) await retry.held;
        return HttpResponse.json({ id: `a-${posts}` }, { status: 201 });
      }),
      codeAccepted()
    );
    renderDialog(MANY_ROLES);
    await screen.findByRole("button", { name: "Save employment" });
    fireEvent.click(screen.getByRole("checkbox", { name: "staff" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "guide" }));
    fireEvent.click(await readyAssign());
    await screen.findByLabelText("Authenticator code");
    verifyCode();
    await waitFor(() => expect(posts).toBe(3));
    list.answer();
    await settle();
    const changes = [
      screen.getByLabelText("Assignment scope"),
      screen.getByRole("button", { name: "Assign" }),
      screen.getByRole("button", { name: "Deactivate account" }),
    ];
    for (const change of changes) expect(change).toBeDisabled();
    retry.answer();
    await waitFor(() => expect(changes[0]).toBeEnabled());
    expect(posts).toBe(3);
  });

  it.each([
    ["Save CMS access", "Deactivate account"],
    ["Deactivate account", "Save CMS access"],
  ])(
    "while %s is sent or waits for its code, %s cannot start",
    async (first, second) => {
      const { held, answer } = holdResponse();
      const patches: unknown[] = [];
      server.use(
        recordWith({}),
        http.patch(`${BASE}/api/v1/auth/users/u-1`, async ({ request }) => {
          patches.push(await request.json());
          await held;
          return needsCode();
        })
      );
      renderDialog();
      await screen.findByRole("button", { name: "Save employment" });
      const access = screen.getByRole("combobox", { name: "CMS access" });
      fireEvent.change(access, { target: { value: "writer" } });
      const others = [
        second,
        "Save employment",
        "Help this person sign in",
      ].map((name) => screen.getByRole("button", { name }));
      fireEvent.click(screen.getByRole("button", { name: first }));
      await waitFor(() => expect(others[0]).toBeDisabled());
      expect(others[1]).toBeDisabled();
      fireEvent.click(others[0] as HTMLElement);
      answer();
      const code = await screen.findByLabelText("Authenticator code");
      expect(code).toHaveFocus();
      expect(others[0]).toBeDisabled();
      expect(others[1]).toBeDisabled();
      expect(screen.getAllByLabelText("Authenticator code")).toHaveLength(1);
      fireEvent.click(
        screen.getByRole("button", { name: "Cancel this change" })
      );
      expect(others[0]).toBeEnabled();
      expect(others[1]).toBeEnabled();
      expect(patches).toHaveLength(1);
    }
  );

  it.each([
    ["Save CMS access", "Deactivate account"],
    ["Deactivate account", "Save CMS access"],
    ["Deactivate account", "Deactivate account"],
    ["Assign", "Assign"],
    ["Assign", "Save employment"],
  ])(
    "starts one change when %s and %s are pressed in the same moment",
    async (first, second) => {
      const sent = vi.fn();
      function take() {
        sent();
        return HttpResponse.json({ id: "a-1" }, { status: 201 });
      }
      server.use(
        recordWith({}),
        http.post(ASSIGN_URL, take),
        http.patch(`${BASE}/api/v1/auth/users/u-1`, take),
        http.patch(`${BASE}/api/v1/hr/employment/u-1`, take)
      );
      renderDialog();
      await screen.findByRole("button", { name: "Save employment" });
      fireEvent.click(screen.getByRole("checkbox", { name: "staff" }));
      fireEvent.change(screen.getByRole("combobox", { name: "CMS access" }), {
        target: { value: "writer" },
      });
      fireEvent.change(screen.getByLabelText("Position"), {
        target: { value: "Forecaster" },
      });
      const [one, two] = [first, second].map((name) =>
        screen.getByRole("button", { name })
      );
      await waitFor(() => expect(one).toBeEnabled());
      await waitFor(() => expect(two).toBeEnabled());
      // One act: nothing is drawn between the two presses.
      act(() => {
        one?.click();
        two?.click();
      });
      await waitFor(() => expect(sent).toHaveBeenCalled());
      await settle();
      expect(sent).toHaveBeenCalledOnce();
      expect(screen.getByLabelText("Assignment scope")).toBeEnabled();
    }
  );

  it("locks the rest while the sign-in link waits for its code", async () => {
    server.use(
      recordWith({}),
      http.post(`${BASE}/api/v1/auth/onboarding/u-1/sign-in-setup`, needsCode)
    );
    renderDialog();
    await screen.findByRole("button", { name: "Save employment" });
    fireEvent.click(
      screen.getByRole("button", { name: "Help this person sign in" })
    );
    fireEvent.click(screen.getByRole("checkbox", { name: IDENTITY_CONFIRMED }));
    fireEvent.change(screen.getByLabelText(SETUP_REASON), {
      target: { value: "Their work mailbox is not live yet." },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Show the code to scan" })
    );
    await screen.findByLabelText("Authenticator code");
    const deactivate = screen.getByRole("button", {
      name: "Deactivate account",
    });
    expect(deactivate).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel this change" }));
    expect(deactivate).toBeEnabled();
  });

  const GIVEN = { id: "a-1", role_id: "r-staff", scope: "SELF" };
  const UNFINISHED_EXPIRY =
    "Finish the expiry with a valid date and time, or clear it.";

  /** A browser reports a date that is typed in part as an empty value and `badInput`. */
  function typedInPart(field: HTMLElement) {
    const validity = { badInput: true };
    Object.defineProperty(field, "validity", {
      configurable: true,
      value: validity,
    });
    return {
      takenAway: () => {
        validity.badInput = false;
      },
    };
  }

  it.each(["is not on the screen yet", "is on its way", "is on the screen"])(
    "does not send a role again that somebody else gave meanwhile, when that %s",
    async (seen) => {
      const posts = vi.fn();
      const { held, answer } = holdResponse();
      let given: unknown[] = [];
      let older = false;
      server.use(
        recordWith({}),
        http.get(ASSIGN_URL, async () => {
          const data = given;
          if (older) {
            older = false;
            await held;
            return HttpResponse.json({ data: [], count: 0 });
          }
          return HttpResponse.json({ data, count: data.length });
        }),
        http.post(ASSIGN_URL, () => {
          posts();
          return needsCode();
        }),
        codeAccepted()
      );
      const { queryClient } = renderDialog(MANY_ROLES);
      await screen.findByRole("button", { name: "Save employment" });
      fireEvent.click(screen.getByRole("checkbox", { name: "staff" }));
      fireEvent.click(await readyAssign());
      await screen.findByLabelText("Authenticator code");
      if (seen === "is on its way") {
        // Asked before the other administrator saved, answered after it.
        older = true;
        queryClient.invalidateQueries().catch(() => undefined);
        await waitFor(() => expect(older).toBe(false));
      }
      given = [GIVEN];
      if (seen === "is on the screen") {
        await act(() => queryClient.invalidateQueries());
        await screen.findByRole("button", { name: "Revoke staff" });
      }
      verifyCode();
      expect(
        await screen.findByText(
          "staff was not assigned: this person has it already."
        )
      ).toBeVisible();
      answer();
      expect(
        await screen.findByRole("button", { name: "Revoke staff" })
      ).toBeVisible();
      expect(posts).toHaveBeenCalledOnce();
      expect(
        screen.getByRole("button", { name: "Deactivate account" })
      ).toBeEnabled();
    }
  );

  it("does not send a role at the first press that somebody else gave since the list was drawn", async () => {
    const posts: unknown[] = [];
    let given: unknown[] = [];
    server.use(
      recordWith({}),
      http.get(ASSIGN_URL, () =>
        HttpResponse.json({ data: given, count: given.length })
      ),
      http.post(ASSIGN_URL, async ({ request }) => {
        posts.push(await request.json());
        return HttpResponse.json({ id: "a-2" }, { status: 201 });
      })
    );
    renderDialog(MANY_ROLES);
    await screen.findByRole("button", { name: "Save employment" });
    fireEvent.click(screen.getByRole("checkbox", { name: "staff" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "guide" }));
    const assign = await readyAssign();
    given = [GIVEN];
    fireEvent.click(assign);
    expect(
      await screen.findByText(
        "staff was not assigned: this person has it already."
      )
    ).toBeVisible();
    expect(screen.getByText("Assigned: guide.")).toBeVisible();
    expect(posts).toEqual([expect.objectContaining({ role_id: "r-guide" })]);
  });

  it.each(["at the press", "after the code"])(
    "sends nothing when the roles of the person cannot be read %s",
    async (when) => {
      const posts = vi.fn();
      let broken = false;
      server.use(
        recordWith({}),
        http.get(ASSIGN_URL, () =>
          broken
            ? new HttpResponse(null, { status: 500 })
            : HttpResponse.json({ data: [], count: 0 })
        ),
        http.post(ASSIGN_URL, () => {
          posts();
          return needsCode();
        }),
        codeAccepted()
      );
      renderDialog();
      await screen.findByRole("button", { name: "Save employment" });
      fireEvent.click(screen.getByRole("checkbox", { name: "staff" }));
      const assign = await readyAssign();
      broken = when === "at the press";
      fireEvent.click(assign);
      if (!broken) {
        await screen.findByLabelText("Authenticator code");
        broken = true;
        verifyCode();
      }
      expect(
        await screen.findByText(
          "staff was not assigned: the roles this person has could not be checked. Try again."
        )
      ).toBeVisible();
      expect(posts).toHaveBeenCalledTimes(when === "at the press" ? 0 : 1);
      expect(screen.getByRole("checkbox", { name: "staff" })).toBeChecked();
      expect(assign).toBeEnabled();
    }
  );

  it("sends nothing on an older list when the whole page goes away during the look", async () => {
    const posts = vi.fn();
    const { held, answer } = holdResponse();
    let looks = 0;
    server.use(
      recordWith({}),
      http.get(ASSIGN_URL, async () => {
        looks += 1;
        if (looks === 1) return HttpResponse.json({ data: [], count: 0 });
        await held;
        return HttpResponse.json({ data: [GIVEN], count: 1 });
      }),
      http.post(ASSIGN_URL, () => {
        posts();
        return HttpResponse.json({ id: "a-2" }, { status: 201 });
      })
    );
    const { unmount } = renderDialog();
    await screen.findByRole("button", { name: "Save employment" });
    fireEvent.click(screen.getByRole("checkbox", { name: "staff" }));
    fireEvent.click(await readyAssign());
    await waitFor(() => expect(looks).toBe(2));
    unmount();
    answer();
    await settle();
    expect(posts).not.toHaveBeenCalled();
  });

  const PAUSED = { ...GIVEN, is_effective: false };
  const ENDED = { ...PAUSED, effective_to: "2020-01-01T00:00:00Z" };

  it.each<[string, Record<string, unknown>[], boolean, boolean]>([
    ["is suspended", [PAUSED], false, true],
    [
      "is suspended and has an end to come",
      [{ ...PAUSED, effective_to: "2099-01-01T00:00:00Z" }],
      false,
      true,
    ],
    [
      "is suspended at another employer",
      [{ ...PAUSED, organisation_id: "other" }],
      false,
      true,
    ],
    ["has ended", [ENDED], true, false],
    [
      "has ended and was given again",
      [ENDED, { ...GIVEN, id: "a-9" }],
      false,
      false,
    ],
    ["counts", [GIVEN], false, false],
  ])(
    "offers a role again or not, and says why, when the one the person has %s",
    async (_, had, offered, explained) => {
      server.use(
        recordWith({}),
        http.get(ASSIGN_URL, () =>
          HttpResponse.json({ data: had, count: had.length })
        )
      );
      renderDialog(MANY_ROLES);
      await screen.findAllByRole("button", { name: "Revoke staff" });
      await screen.findByRole("button", { name: "Save employment" });
      expect(screen.queryAllByRole("checkbox", { name: "staff" })).toHaveLength(
        offered ? 1 : 0
      );
      expect(screen.getByRole("checkbox", { name: "guide" })).toBeVisible();
      const note = screen.queryByText(
        "An inactive role can come back by itself",
        { exact: false }
      );
      expect(note !== null).toBe(explained);
    }
  );

  it("does not send a role that somebody else gives while the one before it is on its way", async () => {
    const posts: unknown[] = [];
    let given: unknown[] = [];
    server.use(
      recordWith({}),
      http.get(ASSIGN_URL, () =>
        HttpResponse.json({ data: given, count: given.length })
      ),
      http.post(ASSIGN_URL, async ({ request }) => {
        posts.push(await request.json());
        given = [{ ...GIVEN, role_id: "r-guide" }];
        return HttpResponse.json({ id: "a-2" }, { status: 201 });
      })
    );
    renderDialog(MANY_ROLES);
    await screen.findByRole("button", { name: "Save employment" });
    fireEvent.click(screen.getByRole("checkbox", { name: "staff" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "guide" }));
    fireEvent.click(await readyAssign());
    expect(
      await screen.findByText(
        "guide was not assigned: this person has it already."
      )
    ).toBeVisible();
    expect(screen.getByText("Assigned: staff.")).toBeVisible();
    expect(posts).toEqual([expect.objectContaining({ role_id: "r-staff" })]);
  });

  it("sends no role when Manage was closed during the look, also when it is open again", async () => {
    const said = vi.spyOn(toast, "error");
    said.mockClear();
    const posts = vi.fn();
    const { held, answer } = holdResponse();
    let lists = 0;
    server.use(
      recordWith({}),
      http.get(ASSIGN_URL, async () => {
        lists += 1;
        if (lists === 1) return HttpResponse.json({ data: [], count: 0 });
        if (lists > 2) return HttpResponse.json({ data: [GIVEN], count: 1 });
        // The look before sending: asked first, answered last.
        await held;
        return HttpResponse.json({ data: [], count: 0 });
      }),
      http.post(ASSIGN_URL, () => {
        posts();
        return HttpResponse.json({ id: "a-2" }, { status: 201 });
      })
    );
    const { show } = renderManage();
    await screen.findByRole("button", { name: "Save employment" });
    fireEvent.click(screen.getByRole("checkbox", { name: "staff" }));
    fireEvent.click(await readyAssign());
    await waitFor(() => expect(lists).toBe(2));
    show(false);
    show(true);
    await screen.findByRole("button", { name: "Revoke staff" });
    answer();
    await waitFor(() =>
      expect(said).toHaveBeenCalledExactlyOnceWith(
        "jcharles: staff was not assigned: Manage was closed before it was sent."
      )
    );
    expect(posts).not.toHaveBeenCalled();
  });

  it("stops a batch when Manage is closed, and says what was given and what not", async () => {
    const given = vi.spyOn(toast, "success");
    const not = vi.spyOn(toast, "error");
    given.mockClear();
    not.mockClear();
    const { held, answer } = holdResponse();
    const looks = vi.fn();
    const posts = vi.fn();
    server.use(
      recordWith({}),
      http.get(ASSIGN_URL, () => {
        looks();
        return HttpResponse.json({ data: [], count: 0 });
      }),
      http.post(ASSIGN_URL, async () => {
        posts();
        await held;
        return HttpResponse.json({ id: "a-2" }, { status: 201 });
      })
    );
    const { show } = renderManage();
    await screen.findByRole("button", { name: "Save employment" });
    fireEvent.click(screen.getByRole("checkbox", { name: "staff" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "guide" }));
    fireEvent.click(await readyAssign());
    await waitFor(() => expect(posts).toHaveBeenCalledOnce());
    const looked = looks.mock.calls.length;
    show(false);
    answer();
    await waitFor(() =>
      expect(not).toHaveBeenCalledExactlyOnceWith(
        "jcharles: guide was not assigned: Manage was closed before it was sent."
      )
    );
    expect(given).toHaveBeenCalledExactlyOnceWith("Assigned staff to jcharles");
    await settle();
    expect(posts).toHaveBeenCalledOnce();
    // Nobody needs to know the roles any more either.
    expect(looks).toHaveBeenCalledTimes(looked);
  });

  it.each([
    ["Revoke guide", "jcharles (revoke guide)"],
    ["Deactivate account", "jcharles"],
    ["Assign", "jcharles (staff)"],
    ["Save CMS access", "jcharles"],
    ["Show the code to scan", "jcharles@example.com"],
  ])(
    "says that nothing was made when Manage is closed while %s waits for its code",
    async (action, whom) => {
      const said = vi.spyOn(toast, "info");
      said.mockClear();
      server.use(
        recordWith({}),
        http.get(ASSIGN_URL, () =>
          HttpResponse.json({
            data: [{ id: "a-1", role_id: "r-guide", scope: "SELF" }],
            count: 1,
          })
        ),
        http.post(ASSIGN_URL, needsCode),
        http.delete(`${ASSIGN_URL}/:id`, needsCode),
        http.patch(`${BASE}/api/v1/auth/users/u-1`, needsCode),
        http.post(`${BASE}/api/v1/auth/onboarding/u-1/sign-in-setup`, needsCode)
      );
      const { show } = renderManage();
      await screen.findByRole("button", { name: "Revoke guide" });
      await screen.findByRole("button", { name: "Save employment" });
      fireEvent.click(screen.getByRole("checkbox", { name: "staff" }));
      if (action === "Show the code to scan") {
        fireEvent.click(
          screen.getByRole("button", { name: "Help this person sign in" })
        );
        fireEvent.click(
          screen.getByRole("checkbox", { name: IDENTITY_CONFIRMED })
        );
        fireEvent.change(screen.getByLabelText(SETUP_REASON), {
          target: { value: "Their work mailbox is not live yet." },
        });
      }
      fireEvent.click(screen.getByRole("button", { name: action }));
      await screen.findByLabelText("Authenticator code");
      expect(said).not.toHaveBeenCalled();
      show(false);
      await settle();
      expect(said).toHaveBeenCalledExactlyOnceWith(
        `A change for ${whom} was not made: it needs a fresh two-step check. Open the person again to make it.`
      );
    }
  );

  it("names the role that was given when Manage is closed while the next one waits for its code", async () => {
    const said = vi.spyOn(toast, "info");
    said.mockClear();
    const posts = vi.fn();
    server.use(
      recordWith({}),
      http.post(ASSIGN_URL, () => {
        posts();
        return posts.mock.calls.length === 1
          ? HttpResponse.json({ id: "a-2" }, { status: 201 })
          : needsCode();
      })
    );
    const { show } = renderManage();
    await screen.findByRole("button", { name: "Save employment" });
    fireEvent.click(screen.getByRole("checkbox", { name: "staff" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "guide" }));
    fireEvent.click(await readyAssign());
    await screen.findByLabelText("Authenticator code");
    show(false);
    await settle();
    expect(said).toHaveBeenCalledExactlyOnceWith(
      "Assigned staff to jcharles. A change for jcharles (guide) was not made: it needs a fresh two-step check. Open the person again to make it."
    );
  });

  it("reads the roles again when the answer about one is missing", async () => {
    let given: unknown[] = [];
    server.use(
      recordWith({}),
      http.get(ASSIGN_URL, () =>
        HttpResponse.json({ data: given, count: given.length })
      ),
      http.post(ASSIGN_URL, () => {
        // Stored all the same.
        given = [GIVEN];
        return new HttpResponse(null, { status: 502 });
      })
    );
    renderDialog();
    await screen.findByRole("button", { name: "Save employment" });
    fireEvent.click(screen.getByRole("checkbox", { name: "staff" }));
    fireEvent.click(await readyAssign());
    expect(
      await screen.findByRole("button", { name: "Revoke staff" })
    ).toBeVisible();
    expect(
      screen.getByText("It is not known whether staff was assigned", {
        exact: false,
      })
    ).toBeVisible();
  });

  it("says in a toast that employment was not saved when Manage was closed before the answer", async () => {
    const said = vi.spyOn(toast, "error");
    said.mockClear();
    const { held, answer } = holdResponse();
    const started = vi.fn();
    server.use(
      recordWith({}),
      http.patch(`${BASE}/api/v1/hr/employment/u-1`, async () => {
        started();
        await held;
        return HttpResponse.json(
          { detail: "Outside your department" },
          { status: 403 }
        );
      })
    );
    const { show } = renderManage();
    fireEvent.change(await screen.findByLabelText("Position"), {
      target: { value: "Forecaster" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save employment" }));
    await waitFor(() => expect(started).toHaveBeenCalledOnce());
    show(false);
    answer();
    await waitFor(() =>
      expect(said).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining("jcharles: ")
      )
    );
  });

  it("starts the employment of the next person from their own record", async () => {
    server.use(
      http.get(`${BASE}/api/v1/hr/employment/:userId`, ({ params }) =>
        HttpResponse.json({
          ...RECORD,
          position: params.userId === "u-1" ? "Observer" : "Driver",
        })
      )
    );
    const { showUser } = renderDialog();
    fireEvent.change(await screen.findByLabelText("Position"), {
      target: { value: "Typed for the first person" },
    });
    showUser({ ...USER, id: "u-2" });
    await waitFor(() =>
      expect(screen.getByLabelText("Position")).toHaveValue("Driver")
    );
  });

  it("does not send a role after the code that lost its tick meanwhile", async () => {
    const posts = vi.fn();
    let given: unknown[] = [];
    server.use(
      recordWith({}),
      http.get(ASSIGN_URL, () =>
        HttpResponse.json({ data: given, count: given.length })
      ),
      http.post(ASSIGN_URL, () => {
        posts();
        return needsCode();
      }),
      codeAccepted()
    );
    const { queryClient } = renderDialog(MANY_ROLES);
    await screen.findByRole("button", { name: "Save employment" });
    fireEvent.click(screen.getByRole("checkbox", { name: "staff" }));
    fireEvent.click(await readyAssign());
    await screen.findByLabelText("Authenticator code");
    // Somebody else gives the role, and takes it away again.
    given = [GIVEN];
    await act(() => queryClient.invalidateQueries());
    await screen.findByRole("button", { name: "Revoke staff" });
    given = [];
    await act(() => queryClient.invalidateQueries());
    expect(
      await screen.findByRole("checkbox", { name: "staff" })
    ).not.toBeChecked();
    verifyCode();
    expect(
      await screen.findByText(
        "staff was not assigned: it is no longer ticked, or no longer on the list of roles."
      )
    ).toBeVisible();
    expect(posts).toHaveBeenCalledOnce();
  });

  it("carries no tick over to the next person, whose roles are known already", async () => {
    server.use(
      http.get(`${BASE}/api/v1/hr/employment/:userId`, () =>
        HttpResponse.json(RECORD)
      ),
      http.get(ASSIGN_URL, ({ request }) => {
        const next = new URL(request.url).searchParams.get("user_id") === "u-2";
        const data = next ? [GIVEN] : [];
        return HttpResponse.json({ data, count: data.length });
      })
    );
    const { queryClient, showUser } = renderDialog(MANY_ROLES);
    queryClient.setQueryData(
      authGetRoleAssignmentsQueryKey({ query: { user_id: "u-2" } }),
      { data: [GIVEN], count: 1 }
    );
    await screen.findByRole("button", { name: "Save employment" });
    fireEvent.click(screen.getByRole("checkbox", { name: "staff" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "guide" }));
    showUser({ ...USER, id: "u-2" });
    await screen.findByRole("button", { name: "Revoke staff" });
    expect(screen.getByRole("checkbox", { name: "guide" })).not.toBeChecked();
  });

  it("gives a role in one press when one look fails and the next one works", async () => {
    const posts: unknown[] = [];
    let looks = 0;
    server.use(
      recordWith({}),
      http.get(ASSIGN_URL, () => {
        looks += 1;
        // The first one is the list itself.
        return looks === 2
          ? new HttpResponse(null, { status: 503 })
          : HttpResponse.json({ data: [], count: 0 });
      }),
      http.post(ASSIGN_URL, async ({ request }) => {
        posts.push(await request.json());
        return HttpResponse.json({ id: "a-2" }, { status: 201 });
      })
    );
    renderDialog(MANY_ROLES);
    await screen.findByRole("button", { name: "Save employment" });
    fireEvent.click(screen.getByRole("checkbox", { name: "staff" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "guide" }));
    fireEvent.click(await readyAssign());
    expect(await screen.findByText("Assigned: guide.")).toBeVisible();
    expect(screen.getByText(NOT_ASSIGNED)).toHaveTextContent(
      "staff was not assigned: the roles this person has could not be checked. Try again."
    );
    expect(screen.getByRole("checkbox", { name: "staff" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "guide" })).not.toBeChecked();
    expect(posts).toEqual([expect.objectContaining({ role_id: "r-guide" })]);
  });

  it("does not bring a tick back after a revoke, when it was set before the list was known", async () => {
    const { held, answer } = holdResponse();
    let given: unknown[] = [GIVEN];
    server.use(
      recordWith({}),
      http.get(ASSIGN_URL, async () => {
        await held;
        return HttpResponse.json({ data: given, count: given.length });
      }),
      http.delete(`${ASSIGN_URL}/a-1`, () => {
        given = [];
        return new HttpResponse(null, { status: 204 });
      })
    );
    renderDialog(MANY_ROLES);
    await screen.findByRole("button", { name: "Save employment" });
    fireEvent.click(screen.getByRole("checkbox", { name: "staff" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "guide" }));
    answer();
    fireEvent.click(
      await screen.findByRole("button", { name: "Revoke staff" })
    );
    expect(
      await screen.findByRole("checkbox", { name: "staff" })
    ).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "guide" })).toBeChecked();
  });

  it("reads the roles again after the account was reactivated", async () => {
    let paused = true;
    server.use(
      recordWith({}),
      http.get(ASSIGN_URL, () =>
        HttpResponse.json({ data: [paused ? PAUSED : GIVEN], count: 1 })
      ),
      http.patch(`${BASE}/api/v1/auth/users/u-1`, () => {
        paused = false;
        return HttpResponse.json(USER);
      })
    );
    renderDialog(ROLES, { ...USER, is_active: false });
    expect(
      await screen.findByText("staff · SELF · inactive")
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reactivate account" }));
    expect(await screen.findByText("staff · SELF")).toBeInTheDocument();
  });

  it("shows no roles from before the change when they were still loading", async () => {
    const { held, answer } = holdResponse();
    let active = true;
    let lists = 0;
    server.use(
      recordWith({}),
      http.get(ASSIGN_URL, async () => {
        lists += 1;
        // The first answer was made before the change, and arrives after it.
        const data = [active ? GIVEN : PAUSED];
        if (lists === 1) await held;
        return HttpResponse.json({ data, count: 1 });
      }),
      http.patch(`${BASE}/api/v1/auth/users/u-1`, () => {
        active = false;
        return HttpResponse.json({ ...USER, is_active: false });
      })
    );
    renderDialog();
    await waitFor(() => expect(lists).toBe(1));
    fireEvent.click(screen.getByRole("button", { name: "Deactivate account" }));
    // Both lists are there: the one of this person, read anew.
    expect(
      await screen.findByText("staff · SELF · inactive")
    ).toBeInTheDocument();
    answer();
    await settle();
    expect(screen.getByText("staff · SELF · inactive")).toBeInTheDocument();
    expect(lists).toBe(2);
  });

  it("does not say that a person has no roles when they could not be read", async () => {
    let broken = true;
    server.use(
      recordWith({}),
      http.get(ASSIGN_URL, () =>
        broken
          ? new HttpResponse(null, { status: 500 })
          : HttpResponse.json({
              data: [{ id: "a-1", role_id: "r-gone", scope: "SELF" }],
              count: 1,
            })
      )
    );
    renderDialog();
    expect(
      await screen.findByText("The roles this person has could not be loaded.")
    ).toBeVisible();
    expect(screen.queryByText("No roles assigned.")).toBeNull();
    broken = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("button", { name: "Revoke Unknown role r-gone" })
    ).toBeVisible();
  });

  it("keeps the keyboard on Try again, and tells two unknown roles apart", async () => {
    // Two ids with one start.
    const unknown = ["1", "2"].map(
      (end) => `3f2b9c1a-0000-4000-8000-00000000000${end}`
    );
    let broken = true;
    const { held, answer } = holdResponse();
    const revoked = vi.fn();
    server.use(
      recordWith({}),
      http.get(ASSIGN_URL, async () => {
        if (broken) return new HttpResponse(null, { status: 500 });
        await held;
        const data = unknown.map((role_id, index) => ({
          id: `a-${index + 1}`,
          role_id,
          scope: "SELF",
        }));
        return HttpResponse.json({ data, count: data.length });
      }),
      http.delete(`${ASSIGN_URL}/:id`, ({ params }) => {
        revoked(params.id);
        return new HttpResponse(null, { status: 204 });
      })
    );
    renderDialog();
    const again = await screen.findByRole("button", { name: "Try again" });
    broken = false;
    again.focus();
    fireEvent.click(again);
    expect(
      await screen.findByRole("button", { name: "Loading…" })
    ).toHaveFocus();
    answer();
    await screen.findByRole("button", {
      name: `Revoke Unknown role ${unknown[0]}`,
    });
    fireEvent.click(
      screen.getByRole("button", { name: `Revoke Unknown role ${unknown[1]}` })
    );
    await waitFor(() => expect(revoked).toHaveBeenCalledExactlyOnceWith("a-2"));
  });

  it.each([
    ["refused", 409, "Could not revoke staff from jcharles. Try again."],
    [
      "without an answer",
      502,
      "It is not known whether staff was revoked from jcharles: something went wrong. Check the person's roles before you try again.",
    ],
  ])("reads the roles again when a revoke is %s", async (_, status, words) => {
    const said = vi.spyOn(toast, "error");
    said.mockClear();
    let given: unknown[] = [GIVEN];
    server.use(
      recordWith({}),
      http.get(ASSIGN_URL, () =>
        HttpResponse.json({ data: given, count: given.length })
      ),
      http.delete(`${ASSIGN_URL}/:id`, () => {
        // Somebody else was faster, or it was stored and the answer got lost.
        given = [];
        return HttpResponse.json({}, { status });
      })
    );
    renderDialog();
    await screen.findByRole("button", { name: "Save employment" });
    fireEvent.click(
      await screen.findByRole("button", { name: "Revoke staff" })
    );
    expect(await screen.findByText("No roles assigned.")).toBeVisible();
    expect(said).toHaveBeenCalledExactlyOnceWith(words);
  });

  it("does not say that an account was not changed when the answer is missing", async () => {
    const said = vi.spyOn(toast, "error");
    said.mockClear();
    let given: unknown[] = [];
    server.use(
      recordWith({}),
      http.get(ASSIGN_URL, () =>
        HttpResponse.json({ data: given, count: given.length })
      ),
      http.patch(`${BASE}/api/v1/auth/users/u-1`, () => {
        given = [GIVEN];
        return new HttpResponse(null, { status: 502 });
      })
    );
    renderDialog();
    await screen.findByRole("button", { name: "Save employment" });
    await screen.findByText("No roles assigned.");
    fireEvent.click(screen.getByRole("button", { name: "Deactivate account" }));
    // What depends on the account is read again.
    expect(
      await screen.findByRole("button", { name: "Revoke staff" })
    ).toBeVisible();
    expect(said).toHaveBeenCalledExactlyOnceWith(
      "It is not known whether jcharles was deactivated: something went wrong. Check the account before you try again."
    );
  });

  it("names the person whose CMS access was changed", async () => {
    const said = vi.spyOn(toast, "success");
    said.mockClear();
    server.use(
      recordWith({}),
      http.patch(`${BASE}/api/v1/auth/users/u-1`, () => HttpResponse.json(USER))
    );
    renderDialog();
    fireEvent.change(
      await screen.findByRole("combobox", { name: "CMS access" }),
      { target: { value: "writer" } }
    );
    fireEvent.click(screen.getByRole("button", { name: "Save CMS access" }));
    await waitFor(() =>
      expect(said).toHaveBeenCalledExactlyOnceWith(
        "CMS access of jcharles updated. They must sign in to the CMS again."
      )
    );
  });

  it("waits for a new list when Manage is opened again", async () => {
    const { held, answer } = holdResponse();
    let lists = 0;
    server.use(
      recordWith({}),
      http.get(ASSIGN_URL, async () => {
        lists += 1;
        if (lists > 1) await held;
        const data = lists > 1 ? [GIVEN] : [];
        return HttpResponse.json({ data, count: data.length });
      })
    );
    const { show } = renderManage();
    await screen.findByRole("button", { name: "Save employment" });
    fireEvent.click(screen.getByRole("checkbox", { name: "staff" }));
    await readyAssign();
    show(false);
    show(true);
    fireEvent.click(await screen.findByRole("checkbox", { name: "staff" }));
    expect(screen.getByRole("button", { name: "Assign" })).toBeDisabled();
    answer();
    expect(
      await screen.findByRole("button", { name: "Revoke staff" })
    ).toBeVisible();
    expect(screen.queryByRole("checkbox", { name: "staff" })).toBeNull();
  });

  it("revokes nothing from the old list when Manage is opened again", async () => {
    const { held, answer } = holdResponse();
    let lists = 0;
    server.use(
      recordWith({}),
      http.get(ASSIGN_URL, async () => {
        lists += 1;
        if (lists > 1) await held;
        const data = lists > 1 ? [] : [GIVEN];
        return HttpResponse.json({ data, count: data.length });
      })
    );
    const { show } = renderManage();
    const revoke = () => screen.queryByRole("button", { name: "Revoke staff" });
    await waitFor(() => expect(revoke()).toBeEnabled());
    show(false);
    show(true);
    await waitFor(() => expect(lists).toBe(2));
    expect(revoke()).toBeDisabled();
    answer();
    await waitFor(() => expect(revoke()).toBeNull());
    expect(screen.getByText("No roles assigned.")).toBeVisible();
  });

  it("takes no expiry that is not a date", async () => {
    server.use(recordWith({}));
    renderDialog();
    await screen.findByRole("button", { name: "Save employment" });
    fireEvent.click(screen.getByRole("checkbox", { name: "staff" }));
    const assign = await readyAssign();
    const expiry = screen.getByLabelText("Access expiry");
    fireEvent.change(expiry, { target: { value: "20270-01-01T12:00" } });
    expect(expiry).toHaveAttribute("aria-invalid", "true");
    expect(assign).toBeDisabled();
    expect(assign).toHaveAccessibleDescription(UNFINISHED_EXPIRY);
    fireEvent.change(expiry, { target: { value: "2027-01-01T12:00" } });
    expect(expiry).toHaveAttribute("aria-invalid", "false");
    expect(assign).toBeEnabled();
  });

  it.each(["left", "pressed at once"])(
    "gives no role without an end while the expiry is typed only in part (field %s)",
    async (how) => {
      const posts: unknown[] = [];
      server.use(
        recordWith({}),
        http.post(ASSIGN_URL, async ({ request }) => {
          posts.push(await request.json());
          return HttpResponse.json({ id: "a-1" }, { status: 201 });
        })
      );
      renderDialog();
      await screen.findByRole("button", { name: "Save employment" });
      fireEvent.click(screen.getByRole("checkbox", { name: "staff" }));
      const assign = await readyAssign();
      const expiry = screen.getByLabelText("Access expiry");
      const typed = typedInPart(expiry);
      if (how === "left") fireEvent.blur(expiry);
      else fireEvent.click(assign);
      expect(expiry).toHaveAttribute("aria-invalid", "true");
      expect(assign).toBeDisabled();
      expect(assign).toHaveAccessibleDescription(UNFINISHED_EXPIRY);
      await settle();
      expect(posts).toHaveLength(0);
      // Emptied again: no value changed, so the last key tells it.
      typed.takenAway();
      fireEvent.keyUp(expiry, { key: "Delete" });
      expect(expiry).toHaveAttribute("aria-invalid", "false");
      fireEvent.click(assign);
      await waitFor(() => expect(posts).toHaveLength(1));
      expect(posts[0]).toMatchObject({ effective_to: null });
    }
  );

  it("does not carry a half-typed expiry over to the next person", async () => {
    server.use(
      http.get(`${BASE}/api/v1/hr/employment/:userId`, () =>
        HttpResponse.json(RECORD)
      )
    );
    const { showUser } = renderDialog();
    await screen.findByRole("button", { name: "Save employment" });
    const expiry = screen.getByLabelText("Access expiry");
    typedInPart(expiry);
    fireEvent.blur(expiry);
    expect(expiry).toHaveAttribute("aria-invalid", "true");
    showUser({ ...USER, id: "u-2" });
    const next = screen.getByLabelText("Access expiry");
    expect(next).not.toBe(expiry);
    expect(next).toHaveAttribute("aria-invalid", "false");
  });

  it("sends no employment when the last day is typed in part and Save is pressed at once", async () => {
    const bodies: unknown[] = [];
    server.use(recordWith({}), patchRecord(bodies));
    renderDialog();
    const lastDay = await screen.findByLabelText("Last day of employment");
    fireEvent.change(screen.getByLabelText("Position"), {
      target: { value: "Forecaster" },
    });
    const typed = typedInPart(lastDay);
    const problem =
      "The last day is not complete. Finish it, or press Clear last day.";
    fireEvent.click(screen.getByRole("button", { name: "Save employment" }));
    expect(screen.getByText(problem)).toBeVisible();
    await settle();
    expect(bodies).toHaveLength(0);
    typed.takenAway();
    fireEvent.keyUp(lastDay, { key: "Delete" });
    expect(screen.queryByText(problem)).toBeNull();
  });

  it("does not save an employment without a last day while one is typed only in part", async () => {
    const bodies: unknown[] = [];
    server.use(recordWith({ end_date: "2099-11-15" }), patchRecord(bodies));
    renderDialog();
    const lastDay = await screen.findByLabelText("Last day of employment");
    // One part of the date was cleared: the field reads as empty.
    const typed = typedInPart(lastDay);
    fireEvent.change(lastDay, { target: { value: "" } });
    const save = screen.getByRole("button", { name: "Save employment" });
    expect(save).toBeDisabled();
    expect(
      screen.getByText(
        "The last day is not complete. Finish it, or press Clear last day."
      )
    ).toHaveAttribute("id", "mu-end-error");
    fireEvent.click(save);
    await settle();
    expect(bodies).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Clear last day" }));
    // A new empty value empties the parts in a browser too.
    typed.takenAway();
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toEqual({ employment: { end_date: null } });
  });

  it("says in a toast what was refused after Manage was closed", async () => {
    const said = vi.spyOn(toast, "error");
    said.mockClear();
    const { held, answer } = holdResponse();
    const started = vi.fn();
    server.use(
      recordWith({}),
      http.post(ASSIGN_URL, async () => {
        started();
        await held;
        return HttpResponse.json({ detail: "Not here" }, { status: 400 });
      })
    );
    const { show } = renderManage();
    await screen.findByRole("button", { name: "Save employment" });
    fireEvent.click(screen.getByRole("checkbox", { name: "staff" }));
    fireEvent.click(await readyAssign());
    await waitFor(() => expect(started).toHaveBeenCalledOnce());
    show(false);
    answer();
    await waitFor(() =>
      expect(said).toHaveBeenCalledWith(
        "jcharles: staff was not assigned: Not here"
      )
    );
  });

  it.each([
    [200, "Checking which roles this person has already."],
    [500, "Load them again first."],
  ])(
    "offers Assign only when the roles of the person are known (answer %i)",
    async (status, hint) => {
      const { held, answer } = holdResponse();
      server.use(
        recordWith({}),
        http.get(ASSIGN_URL, async () => {
          if (status === 500) return new HttpResponse(null, { status });
          await held;
          return HttpResponse.json({ data: [], count: 0 });
        })
      );
      renderDialog();
      await screen.findByRole("button", { name: "Save employment" });
      fireEvent.click(screen.getByRole("checkbox", { name: "staff" }));
      expect(await screen.findByText(hint, { exact: false })).toBeVisible();
      const assign = screen.getByRole("button", { name: "Assign" });
      expect(assign).toBeDisabled();
      if (status === 500) return;
      answer();
      await waitFor(() => expect(assign).toBeEnabled());
    }
  );

  it.each([1, 2])(
    "a sign-in link refused after Manage was closed leaves nothing locked (refusal %i)",
    async (last) => {
      const said = vi.spyOn(toast, "info");
      said.mockClear();
      const { held, answer } = holdResponse();
      const started = vi.fn();
      server.use(
        recordWith({}),
        http.post(
          `${BASE}/api/v1/auth/onboarding/u-1/sign-in-setup`,
          async () => {
            started();
            if (started.mock.calls.length === last) await held;
            return needsCode();
          }
        ),
        codeAccepted()
      );
      const { show } = renderManage();
      await screen.findByRole("button", { name: "Save employment" });
      fireEvent.click(
        screen.getByRole("button", { name: "Help this person sign in" })
      );
      fireEvent.click(
        screen.getByRole("checkbox", { name: IDENTITY_CONFIRMED })
      );
      fireEvent.change(screen.getByLabelText(SETUP_REASON), {
        target: { value: "Their work mailbox is not live yet." },
      });
      fireEvent.click(
        screen.getByRole("button", { name: "Show the code to scan" })
      );
      if (last === 2) {
        await screen.findByLabelText("Authenticator code");
        verifyCode();
      }
      await waitFor(() => expect(started).toHaveBeenCalledTimes(last));
      show(false);
      answer();
      await waitFor(() =>
        expect(said).toHaveBeenCalledWith(
          "A change for jcharles@example.com was not made: it needs a fresh two-step check. Open the person again to make it."
        )
      );
      show(true);
      expect(
        await screen.findByRole("button", { name: "Deactivate account" })
      ).toBeEnabled();
      expect(screen.queryByLabelText("Authenticator code")).toBeNull();
    }
  );

  it("keeps the refusal of one role when the rest is sent again", async () => {
    let posts = 0;
    server.use(
      recordWith({}),
      http.post(ASSIGN_URL, () => {
        posts += 1;
        if (posts === 1)
          return HttpResponse.json({ detail: "Not here" }, { status: 400 });
        return posts === 2
          ? needsCode()
          : HttpResponse.json({ id: "a-1" }, { status: 201 });
      }),
      codeAccepted()
    );
    renderDialog(MANY_ROLES);
    await screen.findByRole("button", { name: "Save employment" });
    fireEvent.click(screen.getByRole("checkbox", { name: "manager" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "guide" }));
    fireEvent.click(await readyAssign());
    await screen.findByLabelText("Authenticator code");
    expect(screen.getByText(NOT_ASSIGNED)).toBeVisible();
    verifyCode();
    expect(await screen.findByText("Assigned: guide.")).toBeVisible();
    expect(screen.getByText(NOT_ASSIGNED)).toHaveTextContent(
      "manager was not assigned"
    );
    expect(posts).toBe(3);
  });

  it("ends a waiting CMS change when this person can no longer be edited there", async () => {
    server.use(
      noRecord(),
      http.patch(`${BASE}/api/v1/auth/users/u-1`, needsCode)
    );
    const { showUser } = renderDialog();
    const access = await screen.findByRole("combobox", { name: "CMS access" });
    fireEvent.change(access, { target: { value: "writer" } });
    fireEvent.click(screen.getByRole("button", { name: "Save CMS access" }));
    await screen.findByLabelText("Authenticator code");
    const said = vi.spyOn(toast, "info");
    said.mockClear();
    showUser({ ...USER, is_superuser: true });
    expect(said).toHaveBeenCalledExactlyOnceWith(
      "The CMS access of jcharles was not changed: it can no longer be changed here."
    );
    expect(screen.queryByLabelText("Authenticator code")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Deactivate account" })
    ).toBeEnabled();
  });

  it("locks Revoke while a code is asked for", async () => {
    server.use(
      recordWith({}),
      http.get(ASSIGN_URL, () =>
        HttpResponse.json({
          data: [{ id: "a-1", role_id: "r-guide", scope: "SELF" }],
          count: 1,
        })
      ),
      http.post(ASSIGN_URL, needsCode)
    );
    renderDialog(MANY_ROLES);
    const revoke = await screen.findByRole("button", { name: "Revoke guide" });
    await screen.findByRole("button", { name: "Save employment" });
    fireEvent.click(screen.getByRole("checkbox", { name: "staff" }));
    fireEvent.click(await readyAssign());
    await screen.findByLabelText("Authenticator code");
    expect(revoke).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel this change" }));
    expect(revoke).toBeEnabled();
  });

  it("sends the refused request again, although the employer changed meanwhile", async () => {
    const posts: unknown[] = [];
    let employer = "gaa";
    server.use(
      http.get(`${BASE}/api/v1/hr/employment/u-1`, () =>
        HttpResponse.json({ ...RECORD, organisation_id: employer })
      ),
      http.post(ASSIGN_URL, async ({ request }) => {
        posts.push(await request.json());
        return posts.length === 1
          ? needsCode()
          : HttpResponse.json({ id: "a-1" }, { status: 201 });
      }),
      codeAccepted()
    );
    const { queryClient } = renderDialog();
    await screen.findByRole("button", { name: "Save employment" });
    fireEvent.click(screen.getByRole("checkbox", { name: "staff" }));
    fireEvent.click(await readyAssign());
    await screen.findByLabelText("Authenticator code");
    employer = "another";
    await act(() => queryClient.invalidateQueries());
    verifyCode();
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[0]).toMatchObject({ organisation_id: "gaa" });
    expect(posts[1]).toEqual(posts[0]);
  });

  /** Who, and what, a late refusal names. */
  const LATE: Record<string, string> = {
    Assign: "jcharles (staff)",
    "Deactivate account": "jcharles",
    "Revoke guide": "jcharles (revoke guide)",
    "Save CMS access": "jcharles",
  };

  it.each(["Revoke guide", "Deactivate account", "Assign", "Save CMS access"])(
    "says so when %s is refused after Manage was closed",
    async (action) => {
      const said = vi.spyOn(toast, "info");
      said.mockClear();
      const { held, answer } = holdResponse();
      const started = vi.fn();
      async function refuse() {
        started();
        await held;
        return needsCode();
      }
      server.use(
        recordWith({}),
        http.get(ASSIGN_URL, () =>
          HttpResponse.json({
            data: [{ id: "a-1", role_id: "r-guide", scope: "SELF" }],
            count: 1,
          })
        ),
        http.post(ASSIGN_URL, refuse),
        http.delete(`${ASSIGN_URL}/:id`, refuse),
        http.patch(`${BASE}/api/v1/auth/users/u-1`, refuse)
      );
      const { show } = renderManage();
      await screen.findByRole("button", { name: "Revoke guide" });
      await screen.findByRole("button", { name: "Save employment" });
      fireEvent.click(screen.getByRole("checkbox", { name: "staff" }));
      fireEvent.click(screen.getByRole("button", { name: action }));
      await waitFor(() => expect(started).toHaveBeenCalledOnce());
      show(false);
      answer();
      await waitFor(() =>
        expect(said).toHaveBeenCalledWith(
          `A change for ${LATE[action]} was not made: it needs a fresh two-step check. Open the person again to make it.`
        )
      );
      show(true);
      expect(screen.queryByLabelText("Authenticator code")).toBeNull();
    }
  );

  it.each(["Revoke guide", "Deactivate account", "Assign", "Save CMS access"])(
    "says so for whom when %s is refused again after the code, and Manage was closed",
    async (action) => {
      const said = vi.spyOn(toast, "info");
      said.mockClear();
      const { held, answer } = holdResponse();
      const asked = vi.fn();
      async function refuse() {
        asked();
        if (asked.mock.calls.length === 2) await held;
        return needsCode();
      }
      server.use(
        recordWith({}),
        http.get(ASSIGN_URL, () =>
          HttpResponse.json({
            data: [{ id: "a-1", role_id: "r-guide", scope: "SELF" }],
            count: 1,
          })
        ),
        http.post(ASSIGN_URL, refuse),
        http.delete(`${ASSIGN_URL}/:id`, refuse),
        http.patch(`${BASE}/api/v1/auth/users/u-1`, refuse),
        codeAccepted()
      );
      const { show } = renderManage();
      await screen.findByRole("button", { name: "Revoke guide" });
      await screen.findByRole("button", { name: "Save employment" });
      fireEvent.click(screen.getByRole("checkbox", { name: "staff" }));
      fireEvent.click(screen.getByRole("button", { name: action }));
      await screen.findByLabelText("Authenticator code");
      verifyCode();
      await waitFor(() => expect(asked).toHaveBeenCalledTimes(2));
      show(false);
      answer();
      await waitFor(() =>
        expect(said).toHaveBeenCalledWith(
          expect.stringContaining(`A change for ${LATE[action]} was not made`)
        )
      );
    }
  );

  it.each([
    ["at the press", 0],
    ["after the code", 1],
  ])(
    "does not give CMS access back that somebody else took away, %s",
    async (when, sent) => {
      const writer = { ...USER, cms_access: "writer" as const };
      const saves = vi.fn();
      storedUser = writer;
      server.use(
        noRecord(),
        http.patch(`${BASE}/api/v1/auth/users/u-1`, () => {
          saves();
          return needsCode();
        }),
        codeAccepted()
      );
      // The list behind the dialog does not know yet.
      renderDialog(ROLES, writer);
      const access = await screen.findByRole("combobox", {
        name: "CMS access",
      });
      fireEvent.change(access, { target: { value: "publisher" } });
      if (sent === 0) storedUser = { ...USER, cms_access: "none" };
      fireEvent.click(screen.getByRole("button", { name: "Save CMS access" }));
      if (when === "after the code") {
        await screen.findByLabelText("Authenticator code");
        storedUser = { ...USER, cms_access: "none" };
        verifyCode();
      }
      expect(
        await screen.findByText(
          "CMS access changed elsewhere. Your change was cancelled."
        )
      ).toHaveAttribute("role", "alert");
      expect(access).toHaveValue("none");
      await waitFor(() => expect(access).toBeEnabled());
      expect(saves).toHaveBeenCalledTimes(sent);
      // From here on the screen knows what is stored.
      fireEvent.change(access, { target: { value: "writer" } });
      fireEvent.click(screen.getByRole("button", { name: "Save CMS access" }));
      await screen.findByLabelText("Authenticator code");
      expect(saves).toHaveBeenCalledTimes(sent + 1);
    }
  );

  it("sends no CMS access when Manage changes to somebody else during its look", async () => {
    const said = vi.spyOn(toast, "info");
    said.mockClear();
    const { held, answer } = holdResponse();
    const looks = vi.fn();
    const saves = vi.fn();
    server.use(
      http.get(
        `${BASE}/api/v1/hr/employment/:userId`,
        () => new HttpResponse(null, { status: 404 })
      ),
      http.get(`${BASE}/api/v1/auth/users/u-1`, async () => {
        looks();
        await held;
        return HttpResponse.json(USER);
      }),
      http.patch(`${BASE}/api/v1/auth/users/:userId`, ({ params }) => {
        saves(params.userId);
        return HttpResponse.json(USER);
      })
    );
    const { showUser } = renderDialog();
    fireEvent.change(
      await screen.findByRole("combobox", { name: "CMS access" }),
      { target: { value: "publisher" } }
    );
    fireEvent.click(screen.getByRole("button", { name: "Save CMS access" }));
    await waitFor(() => expect(looks).toHaveBeenCalledOnce());
    showUser({ ...USER, id: "u-2", username: "next" });
    answer();
    await settle();
    expect(saves).not.toHaveBeenCalled();
    expect(said).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("jcharles")
    );
    expect(screen.getByRole("combobox", { name: "CMS access" })).toHaveValue(
      "none"
    );
  });

  it("believes the list when that is newer than its own look at the CMS access", async () => {
    const writer = { ...USER, cms_access: "writer" as const };
    const { held, answer } = holdResponse();
    const looks = vi.fn();
    const saves = vi.fn();
    server.use(
      noRecord(),
      http.get(`${BASE}/api/v1/auth/users/u-1`, async () => {
        looks();
        await held;
        return HttpResponse.json(writer);
      }),
      http.patch(`${BASE}/api/v1/auth/users/u-1`, () => {
        saves();
        return HttpResponse.json(USER);
      })
    );
    const { showUser } = renderDialog(ROLES, writer);
    const access = await screen.findByRole("combobox", { name: "CMS access" });
    fireEvent.change(access, { target: { value: "publisher" } });
    fireEvent.click(screen.getByRole("button", { name: "Save CMS access" }));
    await waitFor(() => expect(looks).toHaveBeenCalledOnce());
    showUser({ ...USER, cms_access: "none" });
    answer();
    expect(
      await screen.findByText(
        "CMS access changed elsewhere. Your change was cancelled."
      )
    ).toHaveAttribute("role", "alert");
    expect(access).toHaveValue("none");
    expect(saves).not.toHaveBeenCalled();
  });

  it.each([
    [
      "was changed by somebody else",
      200,
      "publisher",
      "somebody else changed it meanwhile",
    ],
    ["cannot be read", 503, "none", "what is stored could not be checked"],
    ["is the same", 200, "none", "the dialog was closed before it was sent"],
  ])(
    "changes no CMS access and says so when Manage was closed during the look, and what is stored %s",
    async (_, status, access_now, why) => {
      const said = vi.spyOn(toast, "info");
      said.mockClear();
      const { held, answer } = holdResponse();
      const looks = vi.fn();
      const saves = vi.fn();
      server.use(
        http.patch(`${BASE}/api/v1/auth/users/u-1`, () => {
          saves();
          return HttpResponse.json(USER);
        }),
        noRecord(),
        http.get(`${BASE}/api/v1/auth/users/u-1`, async () => {
          looks();
          await held;
          return HttpResponse.json(
            { ...USER, cms_access: access_now },
            { status }
          );
        })
      );
      const { show } = renderManage();
      const access = await screen.findByRole("combobox", {
        name: "CMS access",
      });
      fireEvent.change(access, { target: { value: "writer" } });
      fireEvent.click(screen.getByRole("button", { name: "Save CMS access" }));
      await waitFor(() => expect(looks).toHaveBeenCalledOnce());
      show(false);
      answer();
      await waitFor(() =>
        expect(said).toHaveBeenCalledExactlyOnceWith(
          `The CMS access of jcharles was not changed: ${why}.`
        )
      );
      await settle();
      expect(saves).not.toHaveBeenCalled();
    }
  );

  it.each([
    [
      "has no answer",
      502,
      "It is not known whether the CMS access of jcharles was changed: something went wrong. What is stored now: No access. Check the account before you try again.",
    ],
    [
      "is refused",
      422,
      "The CMS access of jcharles was not changed: the server refused it.",
    ],
  ])(
    "says in the field, and in a toast once Manage is closed, that a CMS change %s",
    async (_, status, words) => {
      const said = vi.spyOn(toast, "error");
      said.mockClear();
      const { held, answer } = holdResponse();
      const started = vi.fn();
      server.use(
        noRecord(),
        http.patch(`${BASE}/api/v1/auth/users/u-1`, async () => {
          started();
          if (started.mock.calls.length > 1) await held;
          return new HttpResponse(null, { status });
        })
      );
      const { show } = renderManage();
      const access = await screen.findByRole("combobox", {
        name: "CMS access",
      });
      fireEvent.change(access, { target: { value: "writer" } });
      const save = screen.getByRole("button", { name: "Save CMS access" });
      fireEvent.click(save);
      expect(await screen.findByText(words)).toHaveAttribute("role", "alert");
      expect(said).not.toHaveBeenCalled();
      await waitFor(() => expect(save).toBeEnabled());
      fireEvent.click(save);
      await waitFor(() => expect(started).toHaveBeenCalledTimes(2));
      show(false);
      answer();
      await waitFor(() => expect(said).toHaveBeenCalledExactlyOnceWith(words));
    }
  );

  it("can change CMS access again after an answer was lost, with no list to tell what is stored", async () => {
    const said = vi.spyOn(toast, "success");
    said.mockClear();
    let answers = false;
    server.use(
      noRecord(),
      http.patch(`${BASE}/api/v1/auth/users/u-1`, async ({ request }) => {
        storedUser = { ...USER, ...((await request.json()) as object) };
        return answers
          ? HttpResponse.json(storedUser)
          : new HttpResponse(null, { status: 502 });
      })
    );
    renderManage();
    const access = await screen.findByRole("combobox", { name: "CMS access" });
    const save = screen.getByRole("button", { name: "Save CMS access" });
    fireEvent.change(access, { target: { value: "writer" } });
    fireEvent.click(save);
    await waitFor(() => expect(said).toHaveBeenCalledOnce());
    await waitFor(() => expect(save).toBeEnabled());
    answers = true;
    fireEvent.change(access, { target: { value: "publisher" } });
    fireEvent.click(save);
    await waitFor(() => expect(said).toHaveBeenCalledTimes(2));
    expect(storedUser.cms_access).toBe("publisher");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("does not call an unchanged CMS access made when its answer was lost", async () => {
    const said = vi.spyOn(toast, "success");
    said.mockClear();
    server.use(
      noRecord(),
      http.patch(
        `${BASE}/api/v1/auth/users/u-1`,
        () => new HttpResponse(null, { status: 502 })
      )
    );
    renderManage();
    await screen.findByRole("combobox", { name: "CMS access" });
    fireEvent.click(screen.getByRole("button", { name: "Save CMS access" }));
    expect(
      await screen.findByText(
        "It is not known whether the CMS access of jcharles was changed: something went wrong. What is stored now: No access. Check the account before you try again."
      )
    ).toHaveAttribute("role", "alert");
    expect(said).not.toHaveBeenCalled();
  });

  it("names no stored CMS access when that could not be read after a lost answer", async () => {
    let sent = false;
    server.use(
      noRecord(),
      http.get(`${BASE}/api/v1/auth/users/u-1`, () =>
        sent ? new HttpResponse(null, { status: 503 }) : HttpResponse.json(USER)
      ),
      http.patch(`${BASE}/api/v1/auth/users/u-1`, () => {
        sent = true;
        return new HttpResponse(null, { status: 502 });
      })
    );
    renderManage();
    const access = await screen.findByRole("combobox", { name: "CMS access" });
    fireEvent.change(access, { target: { value: "writer" } });
    fireEvent.click(screen.getByRole("button", { name: "Save CMS access" }));
    expect(
      await screen.findByText(
        "It is not known whether the CMS access of jcharles was changed: something went wrong. Check the account before you try again."
      )
    ).toHaveAttribute("role", "alert");
  });

  it("changes no CMS access when the person has become an administrator meanwhile", async () => {
    const said = vi.spyOn(toast, "info");
    said.mockClear();
    const saves = vi.fn();
    server.use(
      noRecord(),
      http.patch(`${BASE}/api/v1/auth/users/u-1`, () => {
        saves();
        return needsCode();
      }),
      codeAccepted()
    );
    renderDialog();
    const access = await screen.findByRole("combobox", { name: "CMS access" });
    fireEvent.change(access, { target: { value: "writer" } });
    fireEvent.click(screen.getByRole("button", { name: "Save CMS access" }));
    await screen.findByLabelText("Authenticator code");
    storedUser = { ...USER, is_superuser: true };
    verifyCode();
    await waitFor(() =>
      expect(said).toHaveBeenCalledExactlyOnceWith(
        "The CMS access of jcharles was not changed: it can no longer be changed here."
      )
    );
    expect(saves).toHaveBeenCalledOnce();
  });

  it("saves CMS access in React's strict mode, where a screen is mounted twice", async () => {
    const saves: unknown[] = [];
    server.use(
      noRecord(),
      http.patch(`${BASE}/api/v1/auth/users/u-1`, async ({ request }) => {
        saves.push(await request.json());
        return HttpResponse.json(USER);
      })
    );
    render(
      <StrictMode>
        <QueryClientProvider client={new QueryClient()}>
          <ManageUserDialog open roles={ROLES} user={USER} />
        </QueryClientProvider>
      </StrictMode>
    );
    const access = await screen.findByRole("combobox", { name: "CMS access" });
    fireEvent.change(access, { target: { value: "writer" } });
    fireEvent.click(screen.getByRole("button", { name: "Save CMS access" }));
    await waitFor(() => expect(saves).toEqual([{ cms_access: "writer" }]));
  });

  it("changes no CMS access when what is stored cannot be read", async () => {
    const saves = vi.fn();
    server.use(
      noRecord(),
      http.get(
        `${BASE}/api/v1/auth/users/u-1`,
        () => new HttpResponse(null, { status: 503 })
      ),
      http.patch(`${BASE}/api/v1/auth/users/u-1`, () => {
        saves();
        return HttpResponse.json(USER);
      })
    );
    renderDialog();
    const access = await screen.findByRole("combobox", { name: "CMS access" });
    fireEvent.change(access, { target: { value: "writer" } });
    fireEvent.click(screen.getByRole("button", { name: "Save CMS access" }));
    expect(
      await screen.findByText(
        "The stored CMS access could not be checked, so nothing was changed. Try again."
      )
    ).toHaveAttribute("role", "alert");
    expect(access).toHaveValue("writer");
    expect(saves).not.toHaveBeenCalled();
  });

  it("says why a CMS change ended when the person became an administrator on its way", async () => {
    const said = vi.spyOn(toast, "info");
    said.mockClear();
    const { held, answer } = holdResponse();
    const started = vi.fn();
    server.use(
      noRecord(),
      http.patch(`${BASE}/api/v1/auth/users/u-1`, async () => {
        started();
        await held;
        return needsCode();
      })
    );
    const { showUser } = renderDialog();
    const access = await screen.findByRole("combobox", { name: "CMS access" });
    fireEvent.change(access, { target: { value: "writer" } });
    fireEvent.click(screen.getByRole("button", { name: "Save CMS access" }));
    await waitFor(() => expect(started).toHaveBeenCalledOnce());
    showUser({ ...USER, is_superuser: true });
    answer();
    await waitFor(() =>
      expect(said).toHaveBeenCalledExactlyOnceWith(
        "The CMS access of jcharles was not changed: it can no longer be changed here."
      )
    );
  });

  it("opens with the usual scope, department and expiry after it was closed", async () => {
    server.use(recordWith({}));
    const { show } = renderManage();
    await screen.findByRole("button", { name: "Save employment" });
    fireEvent.change(screen.getByLabelText("Assignment scope"), {
      target: { value: "DEPARTMENT" },
    });
    fireEvent.change(screen.getByLabelText("Assignment department"), {
      target: { value: "dept_met" },
    });
    fireEvent.change(screen.getByLabelText("Access expiry"), {
      target: { value: "2027-01-01T12:00" },
    });
    show(false);
    show(true);
    const scope = await screen.findByLabelText("Assignment scope");
    expect(scope).toHaveValue("SELF");
    expect(screen.getByLabelText("Access expiry")).toHaveValue("");
    fireEvent.change(scope, { target: { value: "DEPARTMENT" } });
    expect(screen.getByLabelText("Assignment department")).toHaveValue("");
  });

  it.each(["Revoke staff", "Deactivate account", "Reactivate account"])(
    "drops a late refusal for %s when Manage shows another person",
    async (action) => {
      const started = vi.fn();
      const { held, answer } = holdResponse();
      async function refuse() {
        started();
        await held;
        return needsCode();
      }
      server.use(
        http.get(
          `${BASE}/api/v1/hr/employment/:userId`,
          () => new HttpResponse(null, { status: 404 })
        ),
        http.get(`${BASE}/api/v1/auth/role-assignments`, () =>
          HttpResponse.json({
            data: [{ id: "a-1", role_id: "r-staff", scope: "SELF" }],
            count: 1,
          })
        ),
        http.delete(`${BASE}/api/v1/auth/role-assignments/:id`, refuse),
        http.patch(`${BASE}/api/v1/auth/users/:id`, refuse)
      );
      const { showUser, queryClient } = renderDialog(ROLES, {
        ...USER,
        is_active: action !== "Reactivate account",
      });
      fireEvent.click(await screen.findByRole("button", { name: action }));
      await waitFor(() => expect(started).toHaveBeenCalledOnce());
      showUser({ ...USER, id: "u-2" });
      answer();
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));
      expect(screen.queryByLabelText("Authenticator code")).toBeNull();
      expect(started).toHaveBeenCalledOnce();
    }
  );

  it("cancels the CMS change when stored access changes during verification", async () => {
    const save = vi.fn();
    const checking = vi.fn();
    const { held, answer } = holdResponse();
    server.use(
      noRecord(),
      http.patch(`${BASE}/api/v1/auth/users/u-1`, () => {
        save();
        return needsCode();
      }),
      http.post(`${BASE}/api/v1/auth/sessions/me/step-up`, async () => {
        checking();
        await held;
        return HttpResponse.json({
          step_up_verified_at: "2026-12-22T10:00:00Z",
        });
      })
    );
    const { showUser } = renderDialog();
    const access = await screen.findByRole("combobox", { name: "CMS access" });
    fireEvent.change(access, { target: { value: "writer" } });
    fireEvent.click(screen.getByRole("button", { name: "Save CMS access" }));
    await screen.findByLabelText("Authenticator code");
    verifyCode();
    await waitFor(() => expect(checking).toHaveBeenCalledOnce());
    showUser({ ...USER, cms_access: "publisher" });
    expect(access).toHaveValue("publisher");
    expect(access).toBeEnabled();
    expect(screen.queryByLabelText("Authenticator code")).toBeNull();
    expect(
      screen.getByText(
        "CMS access changed elsewhere. Your change was cancelled."
      )
    ).toHaveAttribute("role", "alert");
    answer();
    await settle();
    expect(save).toHaveBeenCalledOnce();
  });

  it("says so when stored access changes before the CMS request is refused", async () => {
    const save = vi.fn();
    const { held, answer } = holdResponse();
    server.use(
      noRecord(),
      http.patch(`${BASE}/api/v1/auth/users/u-1`, async () => {
        save();
        await held;
        return needsCode();
      })
    );
    const { showUser } = renderDialog();
    const access = await screen.findByRole("combobox", { name: "CMS access" });
    fireEvent.change(access, { target: { value: "writer" } });
    fireEvent.click(screen.getByRole("button", { name: "Save CMS access" }));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    showUser({ ...USER, cms_access: "publisher" });
    answer();
    expect(
      await screen.findByText(
        "CMS access changed elsewhere. Your change was cancelled."
      )
    ).toHaveAttribute("role", "alert");
    expect(access).toHaveValue("publisher");
    expect(screen.queryByLabelText("Authenticator code")).toBeNull();
    expect(save).toHaveBeenCalledOnce();
  });

  it("changes nothing when it closes while the code is being checked", async () => {
    let patches = 0;
    let answer: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const started = vi.fn();
    const answered = vi.fn();
    server.use(
      noRecord(),
      http.patch(`${BASE}/api/v1/auth/users/u-1`, () => {
        patches += 1;
        return HttpResponse.json(
          { detail: "Step-up required", code: "step_up_required" },
          { status: 403 }
        );
      }),
      http.post(`${BASE}/api/v1/auth/sessions/me/step-up`, async () => {
        started();
        await held;
        answered();
        return HttpResponse.json({
          step_up_verified_at: "2026-12-22T10:00:00Z",
        });
      })
    );
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const tree = (open: boolean) => (
      <QueryClientProvider client={client}>
        <ManageUserDialog open={open} roles={ROLES} user={USER} />
      </QueryClientProvider>
    );
    const view = render(tree(true));
    fireEvent.click(screen.getByRole("button", { name: "Deactivate account" }));
    fireEvent.change(await screen.findByLabelText("Authenticator code"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
    await waitFor(() => expect(started).toHaveBeenCalledOnce());
    view.rerender(tree(false));
    answer();
    await waitFor(() => expect(answered).toHaveBeenCalledOnce());
    await settle();
    expect(patches).toBe(1);

    view.rerender(tree(true));
    expect(screen.queryByLabelText("Authenticator code")).toBeNull();
  });

  it("does not ask for a code later when it closes before the answer", async () => {
    let answer: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const started = vi.fn();
    const answered = vi.fn();
    server.use(
      noRecord(),
      http.patch(`${BASE}/api/v1/auth/users/u-1`, async () => {
        started();
        await held;
        answered();
        return HttpResponse.json(
          { detail: "Step-up required", code: "step_up_required" },
          { status: 403 }
        );
      })
    );
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const tree = (open: boolean) => (
      <QueryClientProvider client={client}>
        <ManageUserDialog open={open} roles={ROLES} user={USER} />
      </QueryClientProvider>
    );
    const view = render(tree(true));
    fireEvent.click(screen.getByRole("button", { name: "Deactivate account" }));
    await waitFor(() => expect(started).toHaveBeenCalledOnce());
    view.rerender(tree(false));
    answer();
    await waitFor(() => expect(answered).toHaveBeenCalledOnce());
    await settle();
    view.rerender(tree(true));
    expect(screen.queryByLabelText("Authenticator code")).toBeNull();
  });

  it("locks CMS access while its code is asked for, and unlocks it on cancel", async () => {
    server.use(
      noRecord(),
      http.patch(`${BASE}/api/v1/auth/users/u-1`, () =>
        HttpResponse.json(
          { detail: "Step-up required", code: "step_up_required" },
          { status: 403 }
        )
      )
    );
    renderDialog(ROLES);
    const access = await screen.findByRole("combobox", { name: "CMS access" });
    fireEvent.change(access, { target: { value: "writer" } });
    const save = screen.getByRole("button", { name: "Save CMS access" });
    // A press also moves focus to the button; fireEvent.click does not. Without
    // it, focus returns to whatever the dialog focused first as it opened.
    save.focus();
    fireEvent.click(save);
    await screen.findByLabelText("Authenticator code");
    expect(access).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel this change" }));
    expect(access).toBeEnabled();
    expect(access).toHaveValue("writer");
    expect(screen.getByRole("region", { name: "CMS access" })).toHaveFocus();
  });
});
