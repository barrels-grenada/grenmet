import { configureApiClient } from "@barrelsgd/api-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
} from "vitest";
import { AddStaffForm } from "./add-staff-form";
import { JobRolesPerson } from "./job-roles-person";
import { JobRolesSetup } from "./job-roles-setup";
import { JobRolesSwitch } from "./job-roles-switch";
import { JOB_ROLES_KEY } from "./setup-api";
import { StaffSetupManager } from "./staff-setup";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));
const actor = vi.hoisted(() => ({ is_superuser: true }));
vi.mock("@barrelsgd/auth", () => ({ useSessionUser: () => actor }));

const BASE = "http://localhost";
const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const PERSON = id(99);
const HIGH_RISK = /High risk: Approve an alert/u;
const ENDS = "2027-01-06T00:00:00Z";
const NARROW_UNTIL =
  /This department only.*Ends on 5 January 2027 at 8:00\sp\.?m/iu;
const PREVIEW = /This is a preview/u;
const COVERED = /Adds nothing for someone with approver/u;
const WHOLE = /The whole organisation, not only this department/u;
const VERIFY_FIRST = /untick the roles/u;

const role = (n: number, name: string, extra: object = {}) => ({
  role_id: id(n),
  name,
  description: null,
  reach: "department",
  high_risk: false,
  high_risk_permissions: [],
  ask_first: false,
  from_job: null,
  covered_by: [],
  ...extra,
});
const writer = role(1, "writer");
const approver = role(2, "approver", {
  ask_first: true,
  high_risk: true,
  high_risk_permissions: ["Approve an alert"],
});
const junior = role(3, "junior");
let proposals = 0;
const plan = (grade: string, extra: object = {}) => ({
  grade_id: grade,
  grade_label: grade,
  department_id: "met",
  configured: true,
  blocked: null,
  add: [],
  remove: [],
  keep: [],
  review: [],
  ends_with_move: [],
  membership_roles: [],
  // As the server does: another proposal, another revision.
  revision: `proposal-${++proposals}`,
  ...extra,
});
const grades = ["SENIOR", "JUNIOR"].map((code, index) => ({
  id: code,
  department_id: "met",
  code,
  label: code,
  rank: index + 1,
  is_active: true,
}));

const plans = new Map<string, object>();
const planReads: string[] = [];
const sent: { body: unknown; path: string }[] = [];
const keep = async (request: Request) =>
  sent.push({
    body: await request.json(),
    path: new URL(request.url).pathname,
  });
const server = setupServer(
  http.get(`${BASE}/api/v1/hr/setup/job-import`, () =>
    HttpResponse.json({
      departments: [],
      missing_departments: [],
      source_date: null,
    })
  ),
  http.get(`${BASE}/api/v1/hr/departments`, () =>
    HttpResponse.json({ data: [{ id: "met", name: "Met Office" }], count: 1 })
  ),
  http.get(`${BASE}/api/v1/auth/roles`, () =>
    HttpResponse.json({
      data: [
        { id: id(1), name: "writer" },
        { id: id(2), name: "approver" },
        { id: id(3), name: "junior" },
        { id: id(4), name: "other" },
      ],
      count: 4,
    })
  ),
  http.get(`${BASE}/api/v1/hr/setup/job-roles/plan`, ({ request }) => {
    const grade = new URL(request.url).searchParams.get("grade_id") ?? "";
    planReads.push(grade);
    return HttpResponse.json(plans.get(grade) ?? plan(grade));
  }),
  http.post(`${BASE}/api/v1/hr/org/staff`, async ({ request }) => {
    await keep(request);
    return HttpResponse.json({
      user_id: PERSON,
      email: "new@example.com",
      account_created: false,
      approved: true,
      department_id: "met",
      grade_id: "SENIOR",
      roles_granted: [],
      roles_already_held: [],
      email_sent: true,
      message: "Added.",
    });
  }),
  http.post(
    `${BASE}/api/v1/hr/setup/staff/:id/job-roles`,
    async ({ request }) => {
      await keep(request);
      return HttpResponse.json({ added: ["writer"], removed: ["junior"] });
    }
  )
);
beforeAll(() => {
  configureApiClient({ baseURL: BASE });
  server.listen({ onUnhandledRequest: "error" });
});
beforeEach(() => {
  actor.is_superuser = true;
  plans.clear();
  planReads.length = 0;
  sent.length = 0;
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const newClient = () =>
  new QueryClient({ defaultOptions: { queries: { retry: false } } });
function show(children: ReactNode, on = true, client = newClient()) {
  render(
    <QueryClientProvider client={client}>
      <JobRolesSwitch on={on}>{children}</JobRolesSwitch>
    </QueryClientProvider>
  );
}
const addStaff = () => (
  <AddStaffForm
    checkIn="Users"
    email="new@example.com"
    grades={grades}
    organisationId="gaa"
  />
);
const choose = (grade: string) =>
  fireEvent.change(screen.getByLabelText("Department and grade"), {
    target: { value: grade },
  });
/** The job's own list is on the page; until then the same role is among the others. */
const suggestions = () =>
  screen.findByRole("group", { name: "Suggested for this job" });
const save = () =>
  fireEvent.click(screen.getByRole("button", { name: "Add staff" }));

it("ticks what the job suggests and never a high-risk role", async () => {
  plans.set("SENIOR", plan("SENIOR", { add: [writer, approver] }));
  show(addStaff());
  choose("SENIOR");
  await suggestions();
  expect(screen.getByRole("checkbox", { name: "writer" })).toBeChecked();
  expect(screen.getByRole("checkbox", { name: "approver" })).not.toBeChecked();
  expect(screen.getByText(HIGH_RISK)).toBeInTheDocument();
  save();
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.body).toMatchObject({ role_ids: [id(1)] });
});

it("lets a maximum-length role name and its facts wrap", async () => {
  const name = "W".repeat(100);
  plans.set("SENIOR", plan("SENIOR", { add: [{ ...writer, name }] }));
  show(addStaff());
  choose("SENIOR");
  await suggestions();
  const label = screen.getByText(name);
  expect(label.parentElement).toHaveClass("wrap-anywhere");
  expect(screen.getByRole("checkbox", { name })).toBeChecked();
});

it("sends what the person decided instead of what the job suggests", async () => {
  plans.set(
    "SENIOR",
    plan("SENIOR", { add: [writer, approver], revision: "reviewed" })
  );
  show(addStaff());
  choose("SENIOR");
  await suggestions();
  fireEvent.click(await screen.findByRole("checkbox", { name: "writer" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "approver" }));
  // A role outside the list of the job is folded away, with a count of the ticks in it.
  const others = screen.getByText("Other roles (2)").closest("details");
  if (!others) throw new Error("The other roles are not folded");
  expect(others.open).toBe(false);
  others.open = true;
  fireEvent.click(await screen.findByRole("checkbox", { name: "other" }));
  expect(screen.getByText("Other roles (2, 1 ticked)")).toBeInTheDocument();
  save();
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.body).toMatchObject({
    role_ids: [id(2), id(4)],
    suggested_role_ids: [id(2)],
    suggestions_revision: "reviewed",
  });
});

it("says when a role is for the whole organisation, and sends that it was shown", async () => {
  const keeper = role(4, "other", {
    ask_first: true,
    reach: "organisation",
    wider_than_department: true,
  });
  plans.set("SENIOR", plan("SENIOR", { add: [writer, keeper] }));
  show(addStaff());
  choose("SENIOR");
  await suggestions();
  const box = await screen.findByRole("checkbox", { name: "other" });
  expect(box).not.toBeChecked();
  expect(box).toHaveAccessibleDescription(WHOLE);
  fireEvent.click(box);
  save();
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.body).toMatchObject({
    role_ids: [id(1), id(4)],
    organisation_wide_role_ids: [id(4)],
  });
});

it("waits for the new read instead of taking an old proposal from the cache", async () => {
  const client = newClient();
  client.setQueryData(
    [...JOB_ROLES_KEY, "plan", "SENIOR", null],
    plan("SENIOR", { add: [junior], revision: "old" })
  );
  plans.set("SENIOR", plan("SENIOR", { add: [writer], revision: "new" }));
  show(addStaff(), true, client);
  choose("SENIOR");
  expect(screen.getByRole("button", { name: "Add staff" })).toBeDisabled();
  await suggestions();
  expect(screen.getByRole("checkbox", { name: "writer" })).toBeChecked();
  save();
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.body).toMatchObject({
    role_ids: [id(1)],
    suggestions_revision: "new",
  });
});

it("shows the new proposal after a conflict and keeps the typed email", async () => {
  plans.set("SENIOR", plan("SENIOR", { add: [writer], revision: "old" }));
  server.use(
    http.post(
      `${BASE}/api/v1/hr/org/staff`,
      () => {
        plans.set("SENIOR", plan("SENIOR", { add: [junior], revision: "new" }));
        return HttpResponse.json({ detail: "Changed." }, { status: 409 });
      },
      { once: true }
    )
  );
  show(<AddStaffForm checkIn="Users" grades={grades} organisationId="gaa" />);
  const email = screen.getByLabelText("Email address");
  fireEvent.change(email, { target: { value: "typed@example.com" } });
  choose("SENIOR");
  await suggestions();
  fireEvent.click(await screen.findByRole("checkbox", { name: "other" }));
  save();
  expect(await screen.findByText("Changed.")).toBeInTheDocument();
  await waitFor(() =>
    expect(
      within(
        screen.getByRole("group", { name: "Suggested for this job" })
      ).getByRole("checkbox", { name: "junior" })
    ).toBeChecked()
  );
  expect(screen.getByRole("checkbox", { name: "other" })).not.toBeChecked();
  expect(email).toHaveValue("typed@example.com");
  save();
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.body).toMatchObject({
    email: "typed@example.com",
    role_ids: [id(3)],
    suggestions_revision: "new",
  });
});

it("clears the ticks for the next person after a save", async () => {
  plans.set("SENIOR", plan("SENIOR", { add: [writer, approver] }));
  show(addStaff());
  choose("SENIOR");
  await suggestions();
  fireEvent.click(await screen.findByRole("checkbox", { name: "other" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "approver" }));
  save();
  expect(await screen.findByText("Done. Added.")).toBeInTheDocument();
  await suggestions();
  expect(screen.getByRole("checkbox", { name: "writer" })).toBeChecked();
  expect(screen.getByRole("checkbox", { name: "approver" })).not.toBeChecked();
  expect(screen.getByRole("checkbox", { name: "other" })).not.toBeChecked();
});

it("clears the email after a save, so that nothing is given twice", async () => {
  plans.set("SENIOR", plan("SENIOR", { add: [writer] }));
  show(<AddStaffForm checkIn="Users" grades={grades} organisationId="gaa" />);
  const email = screen.getByLabelText("Email address");
  fireEvent.change(email, { target: { value: "typed@example.com" } });
  choose("SENIOR");
  await suggestions();
  fireEvent.click(screen.getByRole("checkbox", { name: "writer" }));
  save();
  expect(
    await screen.findByText("Done. typed@example.com: Added.")
  ).toBeInTheDocument();
  expect(email).toHaveValue("");
  expect(email).toBeInvalid();
});

it("drops the ticks of the last job when another one is chosen", async () => {
  plans.set("SENIOR", plan("SENIOR", { add: [writer, approver] }));
  plans.set("JUNIOR", plan("JUNIOR", { add: [junior] }));
  show(addStaff());
  choose("SENIOR");
  await suggestions();
  fireEvent.click(await screen.findByRole("checkbox", { name: "approver" }));
  choose("JUNIOR");
  // Nothing can be sent before the roles of the new job are known.
  expect(screen.getByRole("button", { name: "Add staff" })).toBeDisabled();
  await suggestions();
  expect(screen.getByRole("checkbox", { name: "junior" })).toBeChecked();
  save();
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.body).toMatchObject({ role_ids: [id(3)] });
});

it("says what to do when the address is not verified yet", async () => {
  plans.set("SENIOR", plan("SENIOR", { add: [writer] }));
  server.use(
    http.post(`${BASE}/api/v1/hr/org/staff`, () =>
      HttpResponse.json(
        { detail: "email_verification_required: verify your email address" },
        { status: 403 }
      )
    )
  );
  show(addStaff());
  choose("SENIOR");
  await suggestions();
  save();
  const text = await screen.findByText(VERIFY_FIRST);
  expect(text).toHaveAttribute("role", "alert");
  expect(text).not.toHaveTextContent("email_verification_required");
});

it.each([
  ["the switch is off", false, true],
  ["the reader is not a superuser", true, false],
])("asks for no suggestion when %s", async (_why, on, superuser) => {
  actor.is_superuser = superuser;
  show(addStaff(), on);
  choose("SENIOR");
  expect(
    await screen.findByRole("checkbox", { name: "writer" })
  ).not.toBeChecked();
  save();
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.body).toMatchObject({ role_ids: [] });
  expect(planReads).toEqual([]);
});

const held = (n: number, name: string) => ({
  ...role(n, name),
  assignment_id: id(n + 50),
});
const change = plan("SENIOR", {
  add: [writer, { ...approver, covered_by: ["approver"] }],
  remove: [held(3, "junior")],
  review: [held(4, "other")],
  revision: "reviewed",
});
const person = (saved: boolean) => (
  <JobRolesPerson
    gradeId="SENIOR"
    name="Test Staff"
    open
    saved={saved}
    userId={PERSON}
  />
);

it("previews a job that is not saved, with nothing to press", async () => {
  plans.set("SENIOR", change);
  show(person(false));
  expect(await screen.findByText(PREVIEW)).toBeInTheDocument();
  expect(screen.getByText("writer")).toBeInTheDocument();
  expect(
    screen.getByRole("group", { name: "Would be suggested to take away" })
  ).toHaveTextContent("junior");
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
});

it("confirms exactly what is ticked and leaves hand-given roles alone", async () => {
  plans.set("SENIOR", change);
  show(person(true));
  expect(await screen.findByText(COVERED)).toBeInTheDocument();
  expect(screen.queryByRole("checkbox", { name: "other" })).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Give 1 role and take away 1 role" })
  );
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toEqual({
    path: `/api/v1/hr/setup/staff/${PERSON}/job-roles`,
    body: {
      grade_id: "SENIOR",
      add_role_ids: [id(1)],
      remove_assignment_ids: [id(53)],
      revision: "reviewed",
    },
  });
});

it("offers the narrower role in place of the wider one of an earlier job", async () => {
  plans.set("SENIOR", {
    ...change,
    // Even a role that is otherwise never ticked: the change only takes access away.
    add: [{ ...writer, ask_first: true, high_risk: true, ends_at: ENDS }],
    remove: [
      {
        ...held(1, "writer"),
        reach: "organisation",
        wider_than_department: true,
        ends_at: ENDS,
      },
    ],
  });
  show(person(true));
  const old = await screen.findByRole("group", { name: "Take away" });
  expect(old).toHaveTextContent("The whole organisation");
  expect(
    screen.getByRole("group", { name: "Suggested for this job" })
  ).toHaveTextContent(NARROW_UNTIL);
  fireEvent.click(
    screen.getByRole("button", { name: "Give 1 role and take away 1 role" })
  );
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.body).toMatchObject({
    add_role_ids: [id(1)],
    remove_assignment_ids: [id(51)],
  });
});

it("keeps an unticked removal when the same proposal is read again", async () => {
  plans.set("SENIOR", change);
  const client = newClient();
  show(person(true), true, client);
  fireEvent.click(await screen.findByRole("checkbox", { name: "junior" }));
  await client.refetchQueries({ queryKey: JOB_ROLES_KEY });
  expect(planReads).toHaveLength(2);
  expect(screen.getByRole("checkbox", { name: "junior" })).not.toBeChecked();
  expect(screen.getByRole("button", { name: "Give 1 role" })).toBeEnabled();
  // Another proposal is looked at anew.
  plans.set("SENIOR", { ...change, revision: "another" });
  await client.refetchQueries({ queryKey: JOB_ROLES_KEY });
  await waitFor(() =>
    expect(screen.getByRole("checkbox", { name: "junior" })).toBeChecked()
  );
});

it("reads the roles again when another job is saved", async () => {
  let stored = "JUNIOR";
  server.use(
    http.get(`${BASE}/api/v1/auth/onboarding/:id`, ({ params }) =>
      HttpResponse.json({
        user_id: params.id,
        email_verified: true,
        password_setup_pending: false,
        activation_pending: false,
        can_issue_activation: false,
        apps: [],
      })
    ),
    http.get(`${BASE}/api/v1/hr/setup/grades`, () => HttpResponse.json(grades)),
    http.get(`${BASE}/api/v1/hr/setup/policies`, () => HttpResponse.json([])),
    http.get(`${BASE}/api/v1/hr/setup/staff`, () =>
      HttpResponse.json([
        {
          user_id: PERSON,
          name: "Test Staff",
          email: "staff@example.com",
          department_id: "met",
          grade_id: stored,
          account_active: true,
          employment_ready: true,
          email_verified: true,
          mailbox_ready: true,
          status: "ready",
        },
      ])
    ),
    http.put(`${BASE}/api/v1/hr/setup/staff/:id`, () => {
      stored = "SENIOR";
      plans.set("SENIOR", plan("SENIOR", { add: [writer] }));
      return HttpResponse.json({ message: "Staff setup saved" });
    })
  );
  plans.set("SENIOR", plan("SENIOR", { ends_with_move: [held(3, "junior")] }));
  show(<StaffSetupManager organisationId="gaa" />);
  const row = (await screen.findByText("Test Staff · ready")).closest(
    "details"
  );
  if (!row) throw new Error("The person is not on the page");
  row.open = true;
  fireEvent(row, new Event("toggle"));
  fireEvent.change(screen.getByLabelText("Grade"), {
    target: { value: "SENIOR" },
  });
  expect(await screen.findByText("Ends with the move")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Save staff setup" }));
  // What was true before the save must not stay on the page.
  await waitFor(() =>
    expect(screen.queryByText("Ends with the move")).toBeNull()
  );
  expect(
    await screen.findByRole("button", { name: "Give 1 role" })
  ).toBeInTheDocument();
});

it.each([200, 409])(
  "sends the list revision and keeps the ticks on a conflict (%s)",
  async (status) => {
    const job = (grade: string, extra: object = {}) => ({
      grade_id: grade,
      grade_label: grade,
      department_id: "met",
      includes_grade_ids: [],
      roles: [],
      membership_roles: [],
      included_roles: [],
      included_membership_roles: [],
      ...extra,
    });
    let storedRoles = [writer];
    server.use(
      http.get(`${BASE}/api/v1/hr/setup/job-roles`, () =>
        HttpResponse.json({
          jobs: [
            job("SENIOR", {
              roles: storedRoles,
              revision: "before",
              includes_grade_ids: ["ARCHIVED"],
            }),
            job("JUNIOR"),
          ],
          choices: [writer, approver],
          membership_choices: [],
          starter_department_ids: [],
        })
      ),
      http.put(
        `${BASE}/api/v1/hr/setup/job-roles/:grade`,
        async ({ request }) => {
          await keep(request);
          if (status === 409) {
            storedRoles = [junior];
            return HttpResponse.json(
              { detail: "This list changed. Reload and check your choices." },
              { status }
            );
          }
          return HttpResponse.json({ message: "Saved." });
        }
      )
    );
    show(<JobRolesSetup organisationId="gaa" />);
    expect(
      await screen.findByRole("heading", { name: "Met Office" })
    ).toBeInTheDocument();
    const senior = (await screen.findByText("SENIOR")).closest("details");
    if (!senior) throw new Error("The job is not on the page");
    senior.open = true;
    fireEvent(senior, new Event("toggle"));
    const archived = await screen.findByRole("checkbox", {
      name: "ARCHIVED (inactive)",
    });
    expect(archived).toBeChecked();
    fireEvent.click(archived);
    fireEvent.click(await screen.findByRole("checkbox", { name: "JUNIOR" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "approver" }));
    fireEvent.click(screen.getByRole("button", { name: "Save list" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({
      path: "/api/v1/hr/setup/job-roles/SENIOR",
      body: {
        includes_grade_ids: ["JUNIOR"],
        membership_role_keys: [],
        revision: "before",
        roles: [
          { role_id: id(1), ask_first: false },
          { role_id: id(2), ask_first: true },
        ],
      },
    });
    if (status === 409) {
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "This list changed"
      );
      expect(archived).not.toBeChecked();
      expect(screen.getByRole("checkbox", { name: "JUNIOR" })).toBeChecked();
      expect(screen.getByRole("checkbox", { name: "approver" })).toBeChecked();
    }
  }
);
