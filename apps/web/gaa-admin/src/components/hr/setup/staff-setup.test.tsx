import { configureApiClient } from "@barrelsgd/api-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { delay, HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { toast } from "sonner";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { STEP_UP_AGAIN_MESSAGE } from "@/components/users/superuser-action-error";
import { StaffSetupManager } from "./staff-setup";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock("@barrelsgd/auth", () => ({
  useSessionUser: () => ({ is_superuser: true }),
}));

const BASE = "http://localhost";
const MISSING_GRADES = /No grades are configured/u;
const PRIVATE_MARKER = /private-marker/u;
const user = {
  user_id: "00000000-0000-4000-8000-000000000001",
  name: "Test Staff",
  email: "staff@example.com",
  number: "",
  department_id: "meteorological_department",
  grade_id: "",
  account_active: true,
  staff_approval_ready: false,
  mailbox_ready: true,
  email_verified: false,
  employment_ready: false,
  employee_number: "MET-004",
  employment_type: "FULL_TIME",
  start_date: null,
  supervisor_id: null,
  status: "draft",
};
const server = setupServer(
  http.get(`${BASE}/api/v1/auth/onboarding/:id`, ({ params }) =>
    HttpResponse.json({
      user_id: params.id,
      email_verified: false,
      password_setup_pending: false,
      activation_pending: false,
      can_issue_activation: true,
      apps: [],
    })
  ),
  http.get(`${BASE}/api/v1/hr/setup/staff`, () => HttpResponse.json([user])),
  http.get(`${BASE}/api/v1/hr/setup/grades`, () => HttpResponse.json([])),
  http.get(`${BASE}/api/v1/hr/setup/policies`, () => HttpResponse.json([])),
  http.get(`${BASE}/api/v1/auth/roles`, () =>
    HttpResponse.json({
      data: [
        { id: "00000000-0000-4000-8000-0000000000a1", name: "staff" },
        { id: "00000000-0000-4000-8000-0000000000a2", name: "reader" },
      ],
      count: 2,
    })
  ),
  http.get(`${BASE}/api/v1/hr/departments`, () =>
    HttpResponse.json({ data: [], count: 0 })
  )
);
beforeAll(() => {
  configureApiClient({ baseURL: BASE });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => {
  server.resetHandlers();
  vi.clearAllMocks();
});
afterAll(() => server.close());
function renderSetup(organisationId?: string) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <StaffSetupManager organisationId={organisationId} />
    </QueryClientProvider>
  );
}
it("explains missing grades and blocks staff saving", async () => {
  renderSetup();
  expect(await screen.findByText(MISSING_GRADES)).toBeInTheDocument();
  fireEvent.click(screen.getByText("Test Staff · draft"));
  expect(
    screen.getByRole("button", { name: "Save staff setup" })
  ).toBeDisabled();
});

it("puts the staff address in its own element (#1365)", async () => {
  renderSetup();
  fireEvent.click(await screen.findByText("Test Staff · draft"));
  const address = screen.getByText("staff@example.com", { selector: "span" });
  expect(address.parentElement?.textContent).toBe(
    "staff@example.com · Email verification pending"
  );
});
it("saves incomplete personnel details and separate mailbox readiness", async () => {
  const saved: unknown[] = [];
  server.use(
    http.get(`${BASE}/api/v1/hr/setup/grades`, () =>
      HttpResponse.json([
        {
          id: "GMS_SENIOR_TECH",
          department_id: "meteorological_department",
          code: "SENIOR_TECH",
          label: "Senior Level Technician",
          rank: 3,
          is_active: true,
        },
      ])
    ),
    http.put(
      `${BASE}/api/v1/hr/setup/staff/${user.user_id}`,
      async ({ request }) => {
        saved.push(await request.json());
        return HttpResponse.json({ message: "Staff setup saved" });
      }
    )
  );
  renderSetup();
  fireEvent.click(await screen.findByText("Test Staff · draft"));
  fireEvent.change(screen.getByLabelText("Grade"), {
    target: { value: "GMS_SENIOR_TECH" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save staff setup" }));
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]).toMatchObject({
    grade_id: "GMS_SENIOR_TECH",
    department_id: "meteorological_department",
    employee_number: "MET-004",
    employment_type: "FULL_TIME",
    start_date: null,
    mailbox_ready: true,
  });
});

it("prefills and persists verified service facts and exposes server validation", async () => {
  const saved: unknown[] = [];
  const details = {
    ...user,
    grade_id: "GMS_SENIOR_TECH",
    start_date: "2024-04-01",
    continuous_service_date: "2020-04-01",
    probation_end_date: "2024-10-01",
    probation_completed_date: "2024-11-01",
    service_details_source: "HR appointment and confirmation letters",
  };
  server.use(
    http.get(`${BASE}/api/v1/hr/setup/staff`, () =>
      HttpResponse.json([details])
    ),
    http.get(`${BASE}/api/v1/hr/setup/grades`, () =>
      HttpResponse.json([
        {
          id: "GMS_SENIOR_TECH",
          department_id: user.department_id,
          code: "SENIOR_TECH",
          label: "Senior Level Technician",
          rank: 3,
          is_active: true,
        },
      ])
    ),
    http.put(
      `${BASE}/api/v1/hr/setup/staff/${user.user_id}`,
      async ({ request }) => {
        saved.push(await request.json());
        return HttpResponse.json(
          {
            detail:
              "Provide the HR source for recorded service and probation facts",
          },
          { status: 400 }
        );
      }
    )
  );
  renderSetup();
  fireEvent.click(await screen.findByText("Test Staff · draft"));
  expect(screen.getByLabelText("Verified continuous service date")).toHaveValue(
    "2020-04-01"
  );
  expect(
    screen.getByLabelText("Verified probation completion date")
  ).toHaveValue("2024-11-01");
  fireEvent.change(
    screen.getByLabelText("Verified probation completion date"),
    { target: { value: "2024-12-01" } }
  );
  fireEvent.click(screen.getByRole("button", { name: "Save staff setup" }));
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]).toMatchObject({
    continuous_service_date: "2020-04-01",
    probation_end_date: "2024-10-01",
    probation_completed_date: "2024-12-01",
    service_details_source: "HR appointment and confirmation letters",
  });
  expect(
    await screen.findByText(
      "Provide the HR source for recorded service and probation facts"
    )
  ).toBeInTheDocument();
});

it("approves a pending registration through Add staff with department and role", async () => {
  const added: unknown[] = [];
  server.use(
    http.get(`${BASE}/api/v1/hr/setup/staff`, () =>
      HttpResponse.json([
        {
          ...user,
          // After the POST the reloaded list shows the approval as done.
          registration_pending: added.length === 0,
          mailbox_ready: false,
          grade_id: "GMS_SENIOR_TECH",
        },
      ])
    ),
    http.get(`${BASE}/api/v1/hr/setup/grades`, () =>
      HttpResponse.json([
        {
          id: "GMS_SENIOR_TECH",
          department_id: "meteorological_department",
          code: "SENIOR_TECH",
          label: "Senior Level Technician",
          rank: 3,
          is_active: true,
        },
      ])
    ),
    http.post(`${BASE}/api/v1/hr/org/staff`, async ({ request }) => {
      added.push(await request.json());
      return HttpResponse.json({
        user_id: user.user_id,
        email: user.email,
        account_created: false,
        approved: true,
        department_id: "meteorological_department",
        grade_id: "GMS_SENIOR_TECH",
        roles_granted: ["reader"],
        roles_already_held: [],
        email_sent: true,
        message: "Account found, approved, roles granted: reader.",
      });
    })
  );
  renderSetup();
  fireEvent.click(await screen.findByText("Test Staff · draft"));
  expect(screen.getByRole("note")).toHaveTextContent(
    "This email address isn’t verified yet."
  );
  fireEvent.click(await screen.findByLabelText("reader"));
  fireEvent.click(screen.getByRole("button", { name: "Approve staff access" }));
  await waitFor(() => expect(added).toHaveLength(1));
  expect(added[0]).toMatchObject({
    email: "staff@example.com",
    expected_user_id: user.user_id,
    department_id: "meteorological_department",
    grade_id: "GMS_SENIOR_TECH",
    role_ids: ["00000000-0000-4000-8000-0000000000a2"],
  });
  await waitFor(() =>
    expect(toast.success).toHaveBeenCalledExactlyOnceWith(
      "Test Staff: Account found, approved, roles granted: reader."
    )
  );
});

const GRADES = [
  {
    id: "GMS_SENIOR_TECH",
    department_id: "meteorological_department",
    code: "SENIOR_TECH",
    label: "Senior Level Technician",
    rank: 3,
    is_active: true,
  },
];
const OTHER = {
  ...user,
  user_id: "00000000-0000-4000-8000-000000000003",
  name: "Other Person",
  email: "other@example.com",
};

/** Opens the second person of the list and types an employee number that is not saved yet. */
async function typeForOther() {
  fireEvent.click(await screen.findByText("Other Person · draft"));
  const [, field] = screen.getAllByLabelText("Verified employee number");
  fireEvent.change(field as HTMLElement, { target: { value: "MET-777" } });
  return field as HTMLElement;
}

/** Serves one person who waits for approval, and another one; the answer to the approval is lost. */
function serveLostApproval() {
  const state = { approved: false, down: false, reads: 0 };
  server.use(
    http.get(`${BASE}/api/v1/hr/setup/staff`, () => {
      state.reads++;
      if (state.down) return new HttpResponse(null, { status: 503 });
      const pending = {
        ...user,
        grade_id: "GMS_SENIOR_TECH",
        registration_pending: !state.approved,
      };
      return HttpResponse.json([pending, OTHER]);
    }),
    http.get(`${BASE}/api/v1/hr/setup/grades`, () => HttpResponse.json(GRADES))
  );
  return state;
}
const NOT_KNOWN =
  "It is not known whether this was saved: something went wrong. Check the person in HR Setup before you try again.";

async function approve() {
  fireEvent.click(await screen.findByText("Test Staff · draft"));
  fireEvent.click(screen.getByRole("button", { name: "Approve staff access" }));
}

it("reads the staff again when the answer to an approval was lost, and keeps what is typed for others", async () => {
  const state = serveLostApproval();
  server.use(
    http.post(`${BASE}/api/v1/hr/org/staff`, () => {
      state.approved = true;
      return new HttpResponse(null, { status: 502 });
    })
  );
  renderSetup();
  const typed = await typeForOther();
  await approve();
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(
      `staff@example.com: ${NOT_KNOWN}`
    )
  );
  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: "Approve staff access" })
    ).toBeNull()
  );
  expect(typed).toBeInTheDocument();
  expect(typed).toHaveValue("MET-777");
});

it("keeps the page when it cannot be read again after a change, and says so", async () => {
  const state = serveLostApproval();
  server.use(
    http.post(`${BASE}/api/v1/hr/org/staff`, () => {
      state.down = true;
      return new HttpResponse(null, { status: 502 });
    })
  );
  renderSetup();
  const typed = await typeForOther();
  await approve();
  const words =
    "The staff could not be read again, so this page may be out of date.";
  expect(await screen.findByText(words)).toHaveAttribute("role", "alert");
  expect(screen.getByText(NOT_KNOWN)).toHaveAttribute("role", "alert");
  expect(typed).toHaveValue("MET-777");
  state.down = false;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(screen.queryByText(words)).toBeNull());
  expect(typed).toHaveValue("MET-777");
});

it("offers to try again when the page could not be read at all", async () => {
  const state = serveLostApproval();
  state.down = true;
  renderSetup();
  const again = await screen.findByRole("button", { name: "Try again" });
  expect(screen.queryByText("Other Person · draft")).toBeNull();
  state.down = false;
  fireEvent.click(again);
  await screen.findByText("Other Person · draft");
});

it("says for whom something was saved, and shows it, while others stay as typed", async () => {
  let number = "MET-004";
  server.use(
    http.get(`${BASE}/api/v1/hr/setup/staff`, () =>
      HttpResponse.json([
        { ...user, employee_number: number, grade_id: "GMS_SENIOR_TECH" },
        OTHER,
      ])
    ),
    http.get(`${BASE}/api/v1/hr/setup/grades`, () => HttpResponse.json(GRADES)),
    http.put(
      `${BASE}/api/v1/hr/setup/staff/${user.user_id}`,
      async ({ request }) => {
        ({ employee_number: number } = (await request.json()) as {
          employee_number: string;
        });
        return HttpResponse.json({ message: "Staff setup saved" });
      }
    )
  );
  renderSetup();
  const typed = await typeForOther();
  fireEvent.click(screen.getByText("Test Staff · draft"));
  const [own] = screen.getAllByLabelText("Verified employee number");
  fireEvent.change(own as HTMLElement, { target: { value: "MET-005" } });
  fireEvent.click(
    screen.getAllByRole("button", {
      name: "Save staff setup",
    })[0] as HTMLElement
  );
  await waitFor(() =>
    expect(toast.success).toHaveBeenCalledExactlyOnceWith("Test Staff: saved.")
  );
  await waitFor(() =>
    expect(
      screen.getAllByLabelText("Verified employee number")[0]
    ).toHaveAttribute("value", "MET-005")
  );
  expect(typed).toHaveValue("MET-777");
});

it("reads the list that is on the screen when an answer comes after the other one was chosen", async () => {
  let answer: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const asked = vi.fn();
  const reads: boolean[] = [];
  server.use(
    http.get(`${BASE}/api/v1/hr/setup/staff`, ({ request }) => {
      const unassigned =
        new URL(request.url).searchParams.get("unassigned") === "true";
      reads.push(unassigned);
      return HttpResponse.json([
        {
          ...user,
          grade_id: "GMS_SENIOR_TECH",
          name: unassigned ? "Una Signed" : "Orla Ganised",
          registration_pending: unassigned,
        },
      ]);
    }),
    http.get(`${BASE}/api/v1/hr/setup/grades`, () => HttpResponse.json(GRADES)),
    http.post(`${BASE}/api/v1/hr/org/staff`, async () => {
      asked();
      await held;
      return HttpResponse.json({ message: "Account found, approved." });
    })
  );
  renderSetup("gaa");
  await screen.findByText("Orla Ganised · draft");
  fireEvent.click(
    screen.getByRole("button", {
      name: "Show accounts awaiting employer assignment",
    })
  );
  fireEvent.click(await screen.findByText("Una Signed · draft"));
  fireEvent.click(screen.getByRole("button", { name: "Approve staff access" }));
  await waitFor(() => expect(asked).toHaveBeenCalledOnce());
  fireEvent.click(
    screen.getByRole("button", { name: "Show organisation staff" })
  );
  await screen.findByText("Orla Ganised · draft");
  reads.length = 0;
  answer();
  await waitFor(() => expect(reads.length).toBeGreaterThan(0));
  expect(reads).not.toContain(true);
  expect(screen.getByText("Orla Ganised · draft")).toBeInTheDocument();
  expect(screen.queryByText("Una Signed · draft")).toBeNull();
});

it("keeps the dialog of a new account open for its link, while the list behind it changes", async () => {
  server.use(
    http.get(`${BASE}/api/v1/hr/setup/staff`, () => HttpResponse.json([user])),
    http.post(`${BASE}/api/v1/auth/onboarding/accounts`, () =>
      HttpResponse.json(
        {
          id: "00000000-0000-4000-8000-000000000009",
          email: "new@example.com",
          username: "new",
          first_name: "Nora",
          last_name: "New",
          full_name: "Nora New",
          is_active: true,
          is_superuser: false,
          cms_access: "none",
          created_at: "2026-12-23T10:00:00Z",
          updated_at: "2026-12-23T10:00:00Z",
        },
        { status: 201 }
      )
    )
  );
  renderSetup("gaa");
  await screen.findByText("Test Staff · draft");
  fireEvent.click(
    screen.getByRole("button", { name: "New account without email" })
  );
  for (const [label, value] of [
    ["First name", "Nora"],
    ["Last name", "New"],
    ["Username", "new"],
    ["Work email address", "new@example.com"],
  ] as const)
    fireEvent.change(await screen.findByLabelText(label), {
      target: { value },
    });
  fireEvent.click(screen.getByRole("button", { name: "Create account" }));
  expect(
    await screen.findByRole("heading", { name: "Set up Nora's access" })
  ).toBeInTheDocument();
  expect(
    await screen.findByRole("button", { name: "Create activation link" })
  ).toBeInTheDocument();
});

it("keeps the refusal visible when Add staff fails", async () => {
  server.use(
    http.get(`${BASE}/api/v1/hr/setup/staff`, () =>
      HttpResponse.json([
        { ...user, registration_pending: true, grade_id: "GMS_SENIOR_TECH" },
      ])
    ),
    http.get(`${BASE}/api/v1/hr/setup/grades`, () =>
      HttpResponse.json([
        {
          id: "GMS_SENIOR_TECH",
          department_id: "meteorological_department",
          code: "SENIOR_TECH",
          label: "Senior Level Technician",
          rank: 3,
          is_active: true,
        },
      ])
    ),
    http.post(`${BASE}/api/v1/hr/org/staff`, () =>
      HttpResponse.json(
        { detail: "Administrator access required" },
        { status: 403 }
      )
    )
  );
  renderSetup();
  fireEvent.click(await screen.findByText("Test Staff · draft"));
  fireEvent.click(screen.getByRole("button", { name: "Approve staff access" }));
  expect(
    await screen.findByText("Administrator access required")
  ).toBeInTheDocument();
});

it("blocks Add staff until a department and grade are chosen", async () => {
  server.use(
    http.get(`${BASE}/api/v1/hr/setup/staff`, () =>
      HttpResponse.json([{ ...user, registration_pending: true }])
    )
  );
  renderSetup();
  fireEvent.click(await screen.findByText("Test Staff · draft"));
  expect(
    screen.getByRole("button", { name: "Approve staff access" })
  ).toBeDisabled();
  expect(
    screen.getByRole("button", { name: "Refresh onboarding status" })
  ).toBeEnabled();
});

it("keeps unassigned accounts separate while grades and policies stay in the selected employer", async () => {
  const staffRequests: URL[] = [];
  const contextRequests: URL[] = [];
  server.use(
    http.get(`${BASE}/api/v1/hr/setup/staff`, ({ request }) => {
      const url = new URL(request.url);
      staffRequests.push(url);
      return HttpResponse.json(
        url.searchParams.get("unassigned") === "true"
          ? [{ ...user, name: "Unassigned Person", organisation_id: null }]
          : [{ ...user, organisation_id: "example" }]
      );
    }),
    http.get(`${BASE}/api/v1/hr/setup/grades`, ({ request }) => {
      contextRequests.push(new URL(request.url));
      return HttpResponse.json([]);
    }),
    http.get(`${BASE}/api/v1/hr/setup/policies`, ({ request }) => {
      contextRequests.push(new URL(request.url));
      return HttpResponse.json([]);
    })
  );
  renderSetup("example");
  await screen.findByText("Test Staff · draft");
  fireEvent.click(
    screen.getByRole("button", {
      name: "Show accounts awaiting employer assignment",
    })
  );
  await screen.findByText("Unassigned Person · draft");
  expect(screen.queryByText("Test Staff · draft")).not.toBeInTheDocument();
  expect(staffRequests[0]?.searchParams.get("organisation_id")).toBe("example");
  const queueRequest = staffRequests.find(
    (url) => url.searchParams.get("unassigned") === "true"
  );
  expect(queueRequest?.searchParams.has("organisation_id")).toBe(false);
  expect(queueRequest).toBeDefined();
  expect(
    contextRequests.every(
      (url) => url.searchParams.get("organisation_id") === "example"
    )
  ).toBe(true);
});

it("assigns an existing employer supervisor during the first unassigned-account save", async () => {
  const supervisorId = "00000000-0000-4000-8000-000000000002";
  const saved: unknown[] = [];
  server.use(
    http.get(`${BASE}/api/v1/hr/setup/staff`, ({ request }) =>
      HttpResponse.json(
        new URL(request.url).searchParams.get("unassigned") === "true"
          ? [
              {
                ...user,
                name: "New Employee",
                department_id: "",
                organisation_id: null,
              },
            ]
          : [
              {
                ...user,
                user_id: supervisorId,
                name: "Existing Supervisor",
                employment_ready: true,
                status: "active",
                organisation_id: "example",
              },
            ]
      )
    ),
    http.get(`${BASE}/api/v1/hr/setup/grades`, () =>
      HttpResponse.json([
        {
          id: "EXAMPLE_STAFF",
          department_id: "meteorological_department",
          code: "STAFF",
          label: "Staff",
          rank: 1,
          is_active: true,
        },
      ])
    ),
    http.put(
      `${BASE}/api/v1/hr/setup/staff/${user.user_id}`,
      async ({ request }) => {
        saved.push(await request.json());
        return HttpResponse.json({ message: "Staff setup saved" });
      }
    )
  );
  renderSetup("example");
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Show accounts awaiting employer assignment",
    })
  );
  fireEvent.click(await screen.findByText("New Employee · draft"));
  fireEvent.change(screen.getByLabelText("Grade"), {
    target: { value: "EXAMPLE_STAFF" },
  });
  expect(
    screen.getByRole("option", { name: "Existing Supervisor" })
  ).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Supervisor"), {
    target: { value: supervisorId },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save staff setup" }));
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]).toMatchObject({
    organisation_id: "example",
    supervisor_id: supervisorId,
    department_id: "meteorological_department",
    grade_id: "EXAMPLE_STAFF",
  });
});

const POLICY = {
  key: "hr:leave",
  allow_self_approval: false,
  require_distinct_approvers: true,
};

/** Serve one policy whose first `refusals` saves need a fresh code; returns what was sent. */
function servePolicy(refusals: number, policy = POLICY) {
  const sent: unknown[] = [];
  let stored = policy;
  server.use(
    http.get(`${BASE}/api/v1/hr/setup/policies`, () =>
      HttpResponse.json([stored])
    ),
    http.put(`${BASE}/api/v1/hr/setup/policies/:key`, async ({ request }) => {
      const change = (await request.json()) as Partial<typeof POLICY>;
      sent.push(change);
      if (sent.length <= refusals) {
        return HttpResponse.json(
          { detail: "Step-up required", code: "step_up_required" },
          { status: 403 }
        );
      }
      stored = { ...stored, ...change };
      return HttpResponse.json(stored);
    }),
    http.post(`${BASE}/api/v1/auth/sessions/me/step-up`, () =>
      HttpResponse.json({ step_up_verified_at: "2026-12-21T10:00:00Z" })
    )
  );
  return sent;
}

it("sends the stored CAP distinct-approver setting whether it is true or false", async () => {
  for (const distinct of [false, true]) {
    const sent = servePolicy(0, {
      ...POLICY,
      key: "cap",
      require_distinct_approvers: distinct,
    });
    const { unmount } = renderSetup();
    const save = await screen.findByRole("button", { name: "Save policy" });
    expect(
      screen.queryByLabelText("Require different people at each approval stage")
    ).toBeNull();
    fireEvent.click(save);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent).toEqual([
      {
        allow_self_approval: false,
        require_distinct_approvers: distinct,
      },
    ]);
    unmount();
  }
});

/** Allow self-approval on the policy, save, and give a good code when asked. */
async function allowSelfApprovalWithCode() {
  renderSetup();
  fireEvent.click(
    await screen.findByLabelText("Allow someone to approve their own request")
  );
  fireEvent.click(
    screen.getByLabelText("Require different people at each approval stage")
  );
  fireEvent.click(screen.getByRole("button", { name: "Save policy" }));
  fireEvent.change(await screen.findByLabelText("Authenticator code"), {
    target: { value: "123456" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
}

it("asks for a fresh code before weakening an approval policy, then saves it (#2274)", async () => {
  const sent = servePolicy(1);
  await allowSelfApprovalWithCode();
  await waitFor(() =>
    expect(screen.queryByLabelText("Authenticator code")).toBeNull()
  );
  const change = {
    allow_self_approval: true,
    require_distinct_approvers: false,
  };
  await waitFor(() => expect(sent).toEqual([change, change]));
  // The list was read again with the new value, and the keyboard stays at the policy.
  await waitFor(() =>
    expect(
      screen.getByLabelText("Allow someone to approve their own request")
    ).toHaveAttribute("checked")
  );
  expect(document.activeElement).toContainElement(
    screen.getByRole("button", { name: "Save policy" })
  );
  expect(document.body).not.toHaveFocus();
});

it("puts the keyboard in the code field, and back at the policy when it is cancelled", async () => {
  const sent = servePolicy(1);
  renderSetup();
  const self = await screen.findByLabelText(
    "Allow someone to approve their own request"
  );
  fireEvent.click(self);
  fireEvent.click(screen.getByRole("button", { name: "Save policy" }));
  expect(await screen.findByLabelText("Authenticator code")).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "Cancel this change" }));
  // The box around this policy, and no larger part of the page.
  const place = document.activeElement as HTMLElement;
  expect(within(place).getAllByRole("button")).toEqual([
    screen.getByRole("button", { name: "Save policy" }),
  ]);
  expect(place).toContainElement(self);
  expect(self).toBeChecked();
  expect(sent).toHaveLength(1);
});

it("says so, and stops, when a policy is refused again after the code", async () => {
  const sent = servePolicy(2);
  await allowSelfApprovalWithCode();
  await screen.findByText(STEP_UP_AGAIN_MESSAGE);
  expect(sent).toHaveLength(2);
  expect(screen.queryByLabelText("Authenticator code")).toBeNull();
});

it("closes the code prompt when a later policy save goes through without it", async () => {
  const sent = servePolicy(1);
  renderSetup();
  const self = await screen.findByLabelText(
    "Allow someone to approve their own request"
  );
  fireEvent.click(self);
  fireEvent.click(screen.getByRole("button", { name: "Save policy" }));
  expect(await screen.findByLabelText("Authenticator code")).toHaveFocus();
  fireEvent.click(self);
  fireEvent.click(screen.getByRole("button", { name: "Save policy" }));
  await waitFor(() => expect(sent).toHaveLength(2));
  await waitFor(() =>
    expect(toast.success).toHaveBeenCalledExactlyOnceWith(
      "hr · leave: saved for future submissions."
    )
  );
  expect(screen.queryByLabelText("Authenticator code")).toBeNull();
  expect(sent[1]).toMatchObject({ allow_self_approval: false });
});

const LIST_HINT = "Show accounts awaiting employer assignment";
const READ_REFUSED = "Your account cannot see the staff list any more.";
const APPROVAL_WAITS =
  "Approval waits until the page was read again, so that nobody is moved back. Select Try again above.";
const IDENTITY = /verified this person's identity/u;
const SAVE_WAITS =
  "Saving waits until the page was read again, so that nothing older is stored. Select Try again above; what you typed stays.";
const OTHER_DEPARTMENT_GRADE = {
  id: "GMS_OTHER_TECH",
  department_id: "other_department",
  code: "OTHER_TECH",
  label: "Other Technician",
  rank: 2,
  is_active: true,
};
const NORA = {
  id: "00000000-0000-4000-8000-000000000009",
  email: "new@example.com",
  username: "new",
  first_name: "Nora",
  last_name: "New",
  full_name: "Nora New",
  is_active: true,
  is_superuser: false,
  cms_access: "none",
  created_at: "2026-12-23T10:00:00Z",
  updated_at: "2026-12-23T10:00:00Z",
};

it("keeps what is typed for another person when an account is created", async () => {
  server.use(
    http.get(`${BASE}/api/v1/hr/setup/staff`, () =>
      HttpResponse.json([user, OTHER])
    ),
    http.post(`${BASE}/api/v1/auth/onboarding/accounts`, () =>
      HttpResponse.json(NORA, { status: 201 })
    )
  );
  renderSetup("gaa");
  const typed = await typeForOther();
  fireEvent.click(
    screen.getByRole("button", { name: "New account without email" })
  );
  for (const [label, value] of [
    ["First name", "Nora"],
    ["Last name", "New"],
    ["Username", "new"],
    ["Work email address", "new@example.com"],
  ] as const)
    fireEvent.change(await screen.findByLabelText(label), {
      target: { value },
    });
  fireEvent.click(screen.getByRole("button", { name: "Create account" }));
  expect(
    await screen.findByText(`Nora is under “${LIST_HINT}”.`)
  ).toBeInTheDocument();
  expect(typed).toBeInTheDocument();
  expect(typed).toHaveValue("MET-777");
});

it("does not show the words of a server error on the first read", async () => {
  server.use(
    http.get(`${BASE}/api/v1/hr/setup/staff`, () =>
      HttpResponse.json(
        { detail: "Upstream https://internal.example.invalid/private-marker" },
        { status: 503 }
      )
    )
  );
  renderSetup();
  expect(
    await screen.findByText("The server did not answer. Try again in a minute.")
  ).toBeInTheDocument();
  expect(screen.queryByText(PRIVATE_MARKER)).toBeNull();
});

it("hides the staff and says so when a later read is refused", async () => {
  renderSetup();
  await screen.findByText("Test Staff · draft");
  server.use(
    http.get(`${BASE}/api/v1/hr/setup/staff`, () =>
      HttpResponse.json({ detail: "Forbidden" }, { status: 403 })
    )
  );
  fireEvent.click(
    screen.getAllByRole("button", {
      name: "Refresh onboarding status",
    })[0] as HTMLElement
  );
  expect(await screen.findByText(READ_REFUSED)).toBeInTheDocument();
  expect(screen.queryByText("Test Staff · draft")).toBeNull();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

const SIGN_IN_AGAIN = "Sign in again with your authenticator code.";
const SIGN_IN_TO_READ =
  "To load the staff lists, sign in with your authenticator code.";

function refuseStaffForTwoSteps() {
  server.use(
    http.get(`${BASE}/api/v1/hr/setup/staff`, () =>
      HttpResponse.json({ detail: SIGN_IN_AGAIN }, { status: 403 })
    )
  );
}

it("keeps what is typed and says how to sign in when a later read needs two steps", async () => {
  server.use(
    http.get(`${BASE}/api/v1/hr/setup/staff`, () =>
      HttpResponse.json([user, OTHER])
    )
  );
  renderSetup();
  const typed = await typeForOther();
  refuseStaffForTwoSteps();
  fireEvent.click(
    screen.getAllByRole("button", {
      name: "Refresh onboarding status",
    })[0] as HTMLElement
  );
  expect(
    await screen.findByText(SIGN_IN_TO_READ, { exact: false })
  ).toBeInTheDocument();
  expect(
    screen.getByText(
      "The staff could not be read again, so this page may be out of date."
    )
  ).toBeInTheDocument();
  expect(screen.queryByText(READ_REFUSED)).toBeNull();
  expect(typed).toBeInTheDocument();
  expect(typed).toHaveValue("MET-777");
});

it("says how to sign in when the first read needs two steps", async () => {
  refuseStaffForTwoSteps();
  renderSetup();
  expect(
    await screen.findByText(SIGN_IN_TO_READ, { exact: false })
  ).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Sign in again" })).toHaveAttribute(
    "href",
    "/signin"
  );
  expect(screen.queryByText(READ_REFUSED)).toBeNull();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

it("reads the onboarding status again when Refresh onboarding status is pressed", async () => {
  const reads = vi.fn();
  server.use(
    http.get(`${BASE}/api/v1/auth/onboarding/:id`, ({ params }) => {
      reads();
      return HttpResponse.json({
        user_id: params.id,
        email_verified: false,
        password_setup_pending: false,
        activation_pending: false,
        can_issue_activation: true,
        apps: [],
      });
    })
  );
  renderSetup();
  fireEvent.click(await screen.findByText("Test Staff · draft"));
  await waitFor(() => expect(reads).toHaveBeenCalled());
  const before = reads.mock.calls.length;
  fireEvent.click(
    screen.getAllByRole("button", {
      name: "Refresh onboarding status",
    })[0] as HTMLElement
  );
  await waitFor(() => expect(reads.mock.calls.length).toBeGreaterThan(before));
});

it("says that a department move ended other roles, and only saved when the department stays", async () => {
  server.use(
    http.get(`${BASE}/api/v1/hr/setup/staff`, () =>
      HttpResponse.json([
        {
          ...user,
          grade_id: "GMS_SENIOR_TECH",
          department_id: "meteorological_department",
        },
      ])
    ),
    http.get(`${BASE}/api/v1/hr/setup/grades`, () =>
      HttpResponse.json([...GRADES, OTHER_DEPARTMENT_GRADE])
    ),
    http.put(`${BASE}/api/v1/hr/setup/staff/${user.user_id}`, () =>
      HttpResponse.json({ message: "Staff setup saved" })
    )
  );
  renderSetup();
  fireEvent.click(await screen.findByText("Test Staff · draft"));
  fireEvent.change(screen.getByLabelText("Grade"), {
    target: { value: "GMS_OTHER_TECH" },
  });
  fireEvent.click(
    screen.getAllByRole("button", {
      name: "Save staff setup",
    })[0] as HTMLElement
  );
  await waitFor(() =>
    expect(toast.success).toHaveBeenCalledExactlyOnceWith(
      "Test Staff: saved. The department was changed. Roles in this organisation end with a move, except ordinary staff access."
    )
  );
});

it("a late answer for a closed account dialog does not replace the form of the next opening", async () => {
  let answer: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const reads = vi.fn();
  server.use(
    http.get(`${BASE}/api/v1/hr/setup/staff`, () => {
      reads();
      return HttpResponse.json([user]);
    }),
    http.post(`${BASE}/api/v1/auth/onboarding/accounts`, async () => {
      await held;
      return HttpResponse.json(NORA, { status: 201 });
    })
  );
  renderSetup("gaa");
  await screen.findByText("Test Staff · draft");
  fireEvent.click(
    screen.getByRole("button", { name: "New account without email" })
  );
  for (const [label, value] of [
    ["First name", "Nora"],
    ["Last name", "New"],
    ["Username", "new"],
    ["Work email address", "new@example.com"],
  ] as const)
    fireEvent.change(await screen.findByLabelText(label), {
      target: { value },
    });
  fireEvent.click(screen.getByRole("button", { name: "Create account" }));
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() =>
    expect(
      screen.queryByRole("heading", { name: "Create a work account" })
    ).toBeNull()
  );
  fireEvent.click(
    screen.getByRole("button", { name: "New account without email" })
  );
  fireEvent.change(await screen.findByLabelText("First name"), {
    target: { value: "Second" },
  });
  const before = reads.mock.calls.length;
  answer();
  await waitFor(() => expect(reads.mock.calls.length).toBeGreaterThan(before));
  expect(
    screen.getByRole("heading", { name: "Create a work account" })
  ).toBeInTheDocument();
  expect(screen.getByLabelText("First name")).toHaveValue("Second");
});

it("asks for the identity check again when a refresh brings another address", async () => {
  let email = user.email;
  server.use(
    http.get(`${BASE}/api/v1/hr/setup/staff`, () =>
      HttpResponse.json([{ ...user, email }])
    )
  );
  renderSetup();
  fireEvent.click(await screen.findByText("Test Staff · draft"));
  fireEvent.click(await screen.findByRole("checkbox", { name: IDENTITY }));
  expect(screen.getByRole("checkbox", { name: IDENTITY })).toBeChecked();
  email = "another@example.com";
  fireEvent.click(
    screen.getByRole("button", { name: "Refresh onboarding status" })
  );
  await screen.findByText("another@example.com", { selector: "span" });
  expect(
    await screen.findByRole("checkbox", { name: IDENTITY })
  ).not.toBeChecked();
});

it("keeps what is typed when a refresh changes another field of the same person", async () => {
  let status = "draft";
  server.use(
    http.get(`${BASE}/api/v1/hr/setup/staff`, () =>
      HttpResponse.json([{ ...user, status }])
    )
  );
  renderSetup();
  fireEvent.click(await screen.findByText("Test Staff · draft"));
  const field = () =>
    screen.getAllByLabelText("Verified employee number")[0] as HTMLElement;
  fireEvent.change(field(), { target: { value: "MET-999" } });
  status = "active";
  fireEvent.click(
    screen.getAllByRole("button", {
      name: "Refresh onboarding status",
    })[0] as HTMLElement
  );
  await screen.findByText("Test Staff · active");
  expect(field()).toHaveValue("MET-999");
});

it("names the department with a renamed grade in the confirmation", async () => {
  server.use(
    http.get(`${BASE}/api/v1/hr/setup/grades`, () => HttpResponse.json(GRADES)),
    http.put(`${BASE}/api/v1/hr/setup/grades/GMS_SENIOR_TECH`, () =>
      HttpResponse.json({ ...GRADES[0], label: "Senior Technician" })
    )
  );
  renderSetup();
  fireEvent.change(await screen.findByLabelText("Grade label"), {
    target: { value: "Senior Technician" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save grade" }));
  await waitFor(() =>
    expect(toast.success).toHaveBeenCalledExactlyOnceWith(
      "meteorological_department — Senior Technician: grade saved."
    )
  );
});

const TWO_GRADES = [
  ...GRADES,
  {
    ...GRADES[0],
    id: "GMS_OTHER_TECH",
    code: "OTHER_TECH",
    department_id: "other_department",
  },
];
const PLACED = { ...user, grade_id: "GMS_SENIOR_TECH" };

/** Serves what `stored` returns as the only person, and keeps what is saved. */
function serveStored(stored: () => typeof PLACED | null) {
  const saved: unknown[] = [];
  server.use(
    http.get(`${BASE}/api/v1/hr/setup/grades`, () =>
      HttpResponse.json(TWO_GRADES)
    ),
    http.get(`${BASE}/api/v1/hr/setup/staff`, () => {
      const person = stored();
      return person
        ? HttpResponse.json([person])
        : new HttpResponse(null, { status: 503 });
    }),
    http.put(
      `${BASE}/api/v1/hr/setup/staff/${user.user_id}`,
      async ({ request }) => {
        saved.push(await request.json());
        return HttpResponse.json({ message: "Staff setup saved" });
      }
    )
  );
  return saved;
}

function typeNumber(value: string) {
  fireEvent.change(screen.getByLabelText("Verified employee number"), {
    target: { value },
  });
}

function saveSetup() {
  fireEvent.click(screen.getByRole("button", { name: "Save staff setup" }));
}

it("a form that was open does not undo a move that somebody else made meanwhile", async () => {
  let stored = PLACED;
  const saved = serveStored(() => stored);
  renderSetup();
  fireEvent.click(await screen.findByText("Test Staff · draft"));
  expect(screen.getByLabelText("Grade")).toHaveValue("GMS_SENIOR_TECH");
  typeNumber("MET-999");
  stored = {
    ...PLACED,
    department_id: "other_department",
    employment_type: "CONTRACT",
    grade_id: "GMS_OTHER_TECH",
  };
  fireEvent.click(
    screen.getByRole("button", { name: "Refresh onboarding status" })
  );
  await waitFor(() =>
    expect(screen.getByLabelText("Grade")).toHaveValue("GMS_OTHER_TECH")
  );
  expect(screen.getByLabelText("Employment type")).toHaveValue("CONTRACT");
  expect(screen.getByLabelText("Verified employee number")).toHaveValue(
    "MET-999"
  );
  saveSetup();
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]).toMatchObject({
    department_id: "other_department",
    employee_number: "MET-999",
    employment_type: "CONTRACT",
    grade_id: "GMS_OTHER_TECH",
  });
  await waitFor(() =>
    expect(toast.success).toHaveBeenCalledExactlyOnceWith("Test Staff: saved.")
  );
});

const OUT_OF_DATE =
  "The staff could not be read again, so this page may be out of date.";
const MOVED = {
  ...PLACED,
  department_id: "other_department",
  grade_id: "GMS_OTHER_TECH",
};

/** The details form waits after a failed read, keeps what is typed, and saves it after a good one. */
async function saveAfterTheNextGoodRead(saved: unknown[], before: number) {
  await screen.findByText(OUT_OF_DATE);
  expect(screen.getByLabelText("Grade")).toHaveValue("GMS_OTHER_TECH");
  typeNumber("MET-005");
  const save = screen.getByRole("button", { name: "Save staff setup" });
  expect(save).toBeDisabled();
  expect(screen.getByText(SAVE_WAITS)).toBeInTheDocument();
  return async () => {
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(save).toBeEnabled());
    expect(screen.getByLabelText("Verified employee number")).toHaveValue(
      "MET-005"
    );
    saveSetup();
    await waitFor(() => expect(saved).toHaveLength(before + 1));
    expect(saved[before]).toMatchObject({
      department_id: "other_department",
      employee_number: "MET-005",
      grade_id: "GMS_OTHER_TECH",
    });
    // Nobody is moved by this save.
    await waitFor(() =>
      expect(toast.success).toHaveBeenLastCalledWith("Test Staff: saved.")
    );
  };
}

it("keeps what was saved when the page cannot be read after it, and waits with the next save", async () => {
  let stored: typeof PLACED | null = PLACED;
  const saved = serveStored(() => stored);
  renderSetup();
  fireEvent.click(await screen.findByText("Test Staff · draft"));
  fireEvent.change(screen.getByLabelText("Grade"), {
    target: { value: "GMS_OTHER_TECH" },
  });
  stored = null;
  saveSetup();
  const saveNow = await saveAfterTheNextGoodRead(saved, 1);
  stored = MOVED;
  await saveNow();
});

it("does not undo an approval in another department when the page cannot be read after it", async () => {
  let stored: (typeof PLACED & { registration_pending?: boolean }) | null = {
    ...PLACED,
    registration_pending: true,
  };
  const saved = serveStored(() => stored);
  server.use(
    http.post(`${BASE}/api/v1/hr/org/staff`, () => {
      stored = null;
      return HttpResponse.json({
        user_id: user.user_id,
        email: user.email,
        account_created: false,
        approved: true,
        department_id: MOVED.department_id,
        grade_id: MOVED.grade_id,
        roles_granted: [],
        roles_already_held: [],
        email_sent: true,
        message: "Account found, approved.",
      });
    })
  );
  renderSetup();
  fireEvent.click(await screen.findByText("Test Staff · draft"));
  fireEvent.change(screen.getByLabelText("Department and grade"), {
    target: { value: "GMS_OTHER_TECH" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Approve staff access" }));
  const saveNow = await saveAfterTheNextGoodRead(saved, 0);
  stored = MOVED;
  await saveNow();
});

it("a refusal counts at once, also when another read of the page never answers", async () => {
  renderSetup();
  await screen.findByText("Test Staff · draft");
  server.use(
    http.get(`${BASE}/api/v1/hr/setup/grades`, async () => {
      await delay("infinite");
      return HttpResponse.json([]);
    }),
    http.get(`${BASE}/api/v1/hr/setup/staff`, () =>
      HttpResponse.json({ detail: "Forbidden" }, { status: 403 })
    )
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Refresh onboarding status" })
  );
  expect(await screen.findByText(READ_REFUSED)).toBeInTheDocument();
  expect(screen.queryByText("Test Staff · draft")).toBeNull();
});

it("a refusal counts also when another read of the page fails before it", async () => {
  renderSetup();
  await screen.findByText("Test Staff · draft");
  server.use(
    http.get(
      `${BASE}/api/v1/hr/setup/grades`,
      () => new HttpResponse(null, { status: 503 })
    ),
    http.get(`${BASE}/api/v1/hr/setup/staff`, async () => {
      await delay(50);
      return HttpResponse.json({ detail: "Forbidden" }, { status: 403 });
    })
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Refresh onboarding status" })
  );
  expect(await screen.findByText(READ_REFUSED)).toBeInTheDocument();
  expect(screen.queryByText("Test Staff · draft")).toBeNull();
});

it("a read that the next one cut short does not bring the old values back", async () => {
  let reads = 0;
  serveStored(() => PLACED);
  server.use(
    http.get(`${BASE}/api/v1/hr/setup/staff`, async () => {
      reads++;
      if (reads === 1) return HttpResponse.json([PLACED]);
      if (reads === 2) await delay("infinite");
      return new HttpResponse(null, { status: 503 });
    })
  );
  renderSetup();
  fireEvent.click(await screen.findByText("Test Staff · draft"));
  fireEvent.change(screen.getByLabelText("Grade"), {
    target: { value: "GMS_OTHER_TECH" },
  });
  saveSetup();
  await waitFor(() => expect(reads).toBe(2));
  fireEvent.click(
    screen.getByRole("button", { name: "Refresh onboarding status" })
  );
  await screen.findByText(
    "The staff could not be read again, so this page may be out of date."
  );
  expect(screen.getByLabelText("Grade")).toHaveValue("GMS_OTHER_TECH");
});

it.each([
  ["once the page was read again", true],
  ["when the page cannot be read after it", false],
])(
  "the form for approval follows a grade that was stored below it, %s",
  async (_when, readable) => {
    const before = { ...PLACED, registration_pending: true };
    let stored: typeof before | null = before;
    const approvals: unknown[] = [];
    const saved = serveStored(() => stored);
    server.use(
      http.post(`${BASE}/api/v1/hr/org/staff`, async ({ request }) => {
        approvals.push(await request.json());
        return HttpResponse.json({ detail: "Not now" }, { status: 409 });
      })
    );
    renderSetup();
    fireEvent.click(await screen.findByText("Test Staff · draft"));
    expect(screen.getByLabelText("Department and grade")).toHaveValue(
      "GMS_SENIOR_TECH"
    );
    fireEvent.change(screen.getByLabelText("Grade"), {
      target: { value: "GMS_OTHER_TECH" },
    });
    stored = readable
      ? {
          ...before,
          department_id: "other_department",
          grade_id: "GMS_OTHER_TECH",
        }
      : null;
    saveSetup();
    await waitFor(() => expect(saved).toHaveLength(1));
    const approval = () =>
      screen.getByRole("button", { name: "Approve staff access" });
    if (!readable) {
      await screen.findByText(OUT_OF_DATE);
      expect(approval()).toBeDisabled();
      expect(screen.getByText(APPROVAL_WAITS)).toBeInTheDocument();
      stored = { ...before, ...MOVED };
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    }
    await waitFor(() =>
      expect(screen.getByLabelText("Department and grade")).toHaveValue(
        "GMS_OTHER_TECH"
      )
    );
    await waitFor(() => expect(approval()).toBeEnabled());
    fireEvent.click(approval());
    await waitFor(() => expect(approvals).toHaveLength(1));
    expect(approvals[0]).toMatchObject({
      department_id: "other_department",
      grade_id: "GMS_OTHER_TECH",
    });
  }
);

it("a refusal also takes away the dialog of a new account and its link", async () => {
  let refused = false;
  server.use(
    http.get(`${BASE}/api/v1/hr/setup/staff`, () =>
      refused
        ? HttpResponse.json({ detail: "Forbidden" }, { status: 403 })
        : HttpResponse.json([user])
    ),
    http.post(`${BASE}/api/v1/auth/onboarding/accounts`, () => {
      refused = true;
      return HttpResponse.json(NORA, { status: 201 });
    })
  );
  renderSetup("gaa");
  await screen.findByText("Test Staff · draft");
  fireEvent.click(
    screen.getByRole("button", { name: "New account without email" })
  );
  for (const [label, value] of [
    ["First name", "Nora"],
    ["Last name", "New"],
    ["Username", "new"],
    ["Work email address", "new@example.com"],
  ] as const)
    fireEvent.change(await screen.findByLabelText(label), {
      target: { value },
    });
  fireEvent.click(screen.getByRole("button", { name: "Create account" }));
  expect(await screen.findByText(READ_REFUSED)).toBeInTheDocument();
  expect(
    screen.queryByRole("heading", { name: "Set up Nora's access" })
  ).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Create activation link" })
  ).toBeNull();
});

const STALE =
  "Somebody changed this person after the page was read. Look at the new values, then save again.";

it("sends the version of the row it shows on the details form, and on the form for approval", async () => {
  const saved: unknown[] = [];
  const added: unknown[] = [];
  server.use(
    http.get(`${BASE}/api/v1/hr/setup/grades`, () => HttpResponse.json(GRADES)),
    http.get(`${BASE}/api/v1/hr/setup/staff`, () =>
      HttpResponse.json([
        {
          ...user,
          grade_id: "GMS_SENIOR_TECH",
          registration_pending: true,
          version: "v-seen-1",
        },
      ])
    ),
    http.put(
      `${BASE}/api/v1/hr/setup/staff/${user.user_id}`,
      async ({ request }) => {
        saved.push(await request.json());
        return HttpResponse.json({ message: "Staff setup saved" });
      }
    ),
    http.post(`${BASE}/api/v1/hr/org/staff`, async ({ request }) => {
      added.push(await request.json());
      return HttpResponse.json({
        user_id: user.user_id,
        email: user.email,
        account_created: false,
        approved: true,
        department_id: "meteorological_department",
        grade_id: "GMS_SENIOR_TECH",
        roles_granted: [],
        roles_already_held: [],
        email_sent: true,
        message: "Approved.",
      });
    })
  );
  renderSetup();
  fireEvent.click(await screen.findByText("Test Staff · draft"));
  saveSetup();
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]).toMatchObject({ expected_version: "v-seen-1" });
  fireEvent.click(screen.getByRole("button", { name: "Approve staff access" }));
  await waitFor(() => expect(added).toHaveLength(1));
  expect(added[0]).toMatchObject({ expected_version: "v-seen-1" });
});

it("shows the sentence of the API after a 409 on the details form, reads again and keeps what is typed", async () => {
  let reads = 0;
  server.use(
    http.get(`${BASE}/api/v1/hr/setup/grades`, () => HttpResponse.json(GRADES)),
    http.get(`${BASE}/api/v1/hr/setup/staff`, () => {
      reads++;
      return HttpResponse.json([
        { ...user, grade_id: "GMS_SENIOR_TECH", version: `v-${reads}` },
      ]);
    }),
    http.put(`${BASE}/api/v1/hr/setup/staff/${user.user_id}`, () =>
      HttpResponse.json({ detail: STALE }, { status: 409 })
    )
  );
  renderSetup();
  fireEvent.click(await screen.findByText("Test Staff · draft"));
  typeNumber("MET-555");
  const before = reads;
  saveSetup();
  expect(await screen.findByText(STALE)).toBeInTheDocument();
  await waitFor(() => expect(reads).toBeGreaterThan(before));
  expect(screen.getByLabelText("Verified employee number")).toHaveValue(
    "MET-555"
  );
});

it("keeps the sentence of the API after a 409 on the form for approval, also when the read stores another grade", async () => {
  let reads = 0;
  server.use(
    http.get(`${BASE}/api/v1/hr/setup/grades`, () =>
      HttpResponse.json(TWO_GRADES)
    ),
    http.get(`${BASE}/api/v1/hr/setup/staff`, () => {
      reads++;
      // The second read has another grade stored, so the form starts anew.
      return HttpResponse.json([
        {
          ...user,
          department_id: reads > 1 ? "other_department" : user.department_id,
          grade_id: reads > 1 ? "GMS_OTHER_TECH" : "GMS_SENIOR_TECH",
          registration_pending: true,
          version: `v-${reads}`,
        },
      ]);
    }),
    http.post(`${BASE}/api/v1/hr/org/staff`, () =>
      HttpResponse.json({ detail: STALE }, { status: 409 })
    )
  );
  renderSetup();
  fireEvent.click(await screen.findByText("Test Staff · draft"));
  const before = reads;
  fireEvent.click(screen.getByRole("button", { name: "Approve staff access" }));
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(`${user.email}: ${STALE}`)
  );
  await waitFor(() => expect(reads).toBeGreaterThan(before));
});

it("shows Choose a grade for an empty grade, with the supervisors of the person's present department", async () => {
  const colleague = {
    ...user,
    user_id: "00000000-0000-4000-8000-000000000009",
    name: "Same Department",
    email: "same@example.com",
    employment_ready: true,
    version: "v-c",
  };
  const elsewhere = {
    ...colleague,
    user_id: "00000000-0000-4000-8000-00000000000a",
    name: "Other Department",
    email: "elsewhere@example.com",
    department_id: "other_department",
  };
  server.use(
    http.get(`${BASE}/api/v1/hr/setup/grades`, () =>
      HttpResponse.json(TWO_GRADES)
    ),
    http.get(`${BASE}/api/v1/hr/setup/staff`, () =>
      HttpResponse.json([
        { ...user, grade_id: "", version: "v-1" },
        colleague,
        elsewhere,
      ])
    )
  );
  renderSetup();
  fireEvent.click(await screen.findByText("Test Staff · draft"));
  const grade = screen.getAllByLabelText("Grade")[0] as HTMLSelectElement;
  expect(grade).toHaveValue("");
  expect(grade.selectedOptions[0]).toHaveTextContent("Choose a grade");
  const supervisor = screen.getAllByLabelText("Supervisor")[0] as HTMLElement;
  expect(supervisor).toHaveTextContent("Same Department");
  expect(supervisor).not.toHaveTextContent("Other Department");
});

it("saves as before when the row has no version", async () => {
  const saved: unknown[] = [];
  server.use(
    http.get(`${BASE}/api/v1/hr/setup/grades`, () => HttpResponse.json(GRADES)),
    http.get(`${BASE}/api/v1/hr/setup/staff`, () =>
      HttpResponse.json([{ ...user, grade_id: "GMS_SENIOR_TECH" }])
    ),
    http.put(
      `${BASE}/api/v1/hr/setup/staff/${user.user_id}`,
      async ({ request }) => {
        saved.push(await request.json());
        return HttpResponse.json({ message: "Staff setup saved" });
      }
    )
  );
  renderSetup();
  fireEvent.click(await screen.findByText("Test Staff · draft"));
  saveSetup();
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]).not.toHaveProperty("expected_version", expect.any(String));
});
