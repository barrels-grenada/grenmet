import { configureApiClient } from "@barrelsgd/api-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { STEP_UP_AGAIN_MESSAGE } from "@/components/users/superuser-action-error";
import { StaffSetupManager } from "./staff-setup";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock("@barrelsgd/auth", () => ({
  useSessionUser: () => ({ is_superuser: true }),
}));

const BASE = "http://localhost";
const MISSING_GRADES = /No grades are configured/u;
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
afterEach(() => server.resetHandlers());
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
    expect(screen.getByRole("status")).toHaveTextContent(
      "Done. Account found, approved, roles granted: reader."
    )
  );
});

const NOT_KNOWN =
  "staff@example.com: It is not known whether this was saved: something went wrong. Check the list of staff before you try again.";

it("reads the staff again, and keeps saying it, when the answer to an approval was lost", async () => {
  let approved = false;
  server.use(
    http.get(`${BASE}/api/v1/hr/setup/staff`, () =>
      HttpResponse.json([
        {
          ...user,
          registration_pending: !approved,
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
    http.post(`${BASE}/api/v1/hr/org/staff`, () => {
      approved = true;
      return new HttpResponse(null, { status: 502 });
    })
  );
  renderSetup();
  fireEvent.click(await screen.findByText("Test Staff · draft"));
  fireEvent.click(screen.getByRole("button", { name: "Approve staff access" }));
  expect(await screen.findByText(NOT_KNOWN)).toHaveAttribute("role", "status");
  fireEvent.click(await screen.findByText("Test Staff · draft"));
  expect(
    screen.queryByRole("button", { name: "Approve staff access" })
  ).toBeNull();
});

it("keeps saying it when the staff cannot be read again either, until that works", async () => {
  let down = false;
  server.use(
    http.get(`${BASE}/api/v1/hr/setup/staff`, () =>
      down
        ? new HttpResponse(null, { status: 503 })
        : HttpResponse.json([
            {
              ...user,
              registration_pending: true,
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
    http.post(`${BASE}/api/v1/hr/org/staff`, () => {
      down = true;
      return new HttpResponse(null, { status: 502 });
    })
  );
  renderSetup();
  fireEvent.click(await screen.findByText("Test Staff · draft"));
  fireEvent.click(screen.getByRole("button", { name: "Approve staff access" }));
  const again = await screen.findByRole("button", { name: "Try again" });
  expect(screen.getByText(NOT_KNOWN)).toBeInTheDocument();
  expect(screen.getByRole("alert")).toBeInTheDocument();
  down = false;
  fireEvent.click(again);
  await screen.findByText("Test Staff · draft");
  expect(screen.getByText(NOT_KNOWN)).toBeInTheDocument();
});

it("reads the list that is on the screen when an answer comes after the other one was chosen", async () => {
  let answer: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const asked = vi.fn();
  const reads: string[] = [];
  server.use(
    http.get(`${BASE}/api/v1/hr/setup/staff`, ({ request }) => {
      const unassigned =
        new URL(request.url).searchParams.get("unassigned") === "true";
      reads.push(unassigned ? "unassigned" : "organisation");
      return HttpResponse.json([
        {
          ...user,
          grade_id: "GMS_SENIOR_TECH",
          name: unassigned ? "Una Signed" : "Orla Ganised",
          registration_pending: unassigned,
        },
      ]);
    }),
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
    http.post(`${BASE}/api/v1/hr/org/staff`, async () => {
      asked();
      await held;
      return new HttpResponse(null, { status: 502 });
    })
  );
  renderSetup("gaa");
  fireEvent.click(
    await screen.findByRole("button", {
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
  expect(await screen.findByText("Orla Ganised · draft")).toBeInTheDocument();
  expect(screen.queryByText("Una Signed · draft")).toBeNull();
  expect(new Set(reads)).toEqual(new Set(["organisation"]));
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
function servePolicy(refusals: number) {
  const sent: unknown[] = [];
  server.use(
    http.get(`${BASE}/api/v1/hr/setup/policies`, () =>
      HttpResponse.json([POLICY])
    ),
    http.put(`${BASE}/api/v1/hr/setup/policies/:key`, async ({ request }) => {
      sent.push(await request.json());
      return sent.length <= refusals
        ? HttpResponse.json(
            { detail: "Step-up required", code: "step_up_required" },
            { status: 403 }
          )
        : HttpResponse.json({ ...POLICY, allow_self_approval: true });
    }),
    http.post(`${BASE}/api/v1/auth/sessions/me/step-up`, () =>
      HttpResponse.json({ step_up_verified_at: "2026-12-21T10:00:00Z" })
    )
  );
  return sent;
}

/** Allow self-approval on the policy, save, and give a good code when asked. */
async function allowSelfApprovalWithCode() {
  renderSetup();
  fireEvent.click(
    await screen.findByLabelText("Allow someone to approve their own request")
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
    require_distinct_approvers: true,
  };
  await waitFor(() => expect(sent).toEqual([change, change]));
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
  await screen.findByLabelText("Authenticator code");
  fireEvent.click(self);
  fireEvent.click(screen.getByRole("button", { name: "Save policy" }));
  await waitFor(() => expect(sent).toHaveLength(2));
  await screen.findByText("Saved for future submissions");
  expect(screen.queryByLabelText("Authenticator code")).toBeNull();
  expect(sent[1]).toMatchObject({ allow_self_approval: false });
});
