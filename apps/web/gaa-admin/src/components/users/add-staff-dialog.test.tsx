import { configureApiClient } from "@barrelsgd/api-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { toast } from "sonner";
import {
  afterAll,
  afterEach,
  beforeAll,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { AddStaffDialog } from "./add-staff-dialog";
import {
  STEP_UP_AGAIN_MESSAGE,
  STEP_UP_CANCELLED_MESSAGE,
} from "./superuser-action-error";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

const BASE = "http://localhost";
const added: unknown[] = [];
const server = setupServer(
  http.get(`${BASE}/api/v1/hr/organisations`, () =>
    HttpResponse.json([{ id: "gaa", code: "gaa", name: "GAA" }])
  ),
  http.get(`${BASE}/api/v1/hr/setup/grades`, () =>
    HttpResponse.json([
      {
        id: "GRADE_ONE",
        department_id: "airport_ops",
        code: "ONE",
        label: "Officer",
        rank: 1,
        is_active: true,
      },
    ])
  ),
  http.get(`${BASE}/api/v1/auth/roles`, () =>
    HttpResponse.json({ data: [], count: 0 })
  ),
  http.post(`${BASE}/api/v1/hr/org/staff`, async ({ request }) => {
    added.push(await request.json());
    return HttpResponse.json({
      user_id: "00000000-0000-4000-8000-000000000002",
      email: "new@example.com",
      account_created: true,
      approved: true,
      department_id: "airport_ops",
      grade_id: "GRADE_ONE",
      roles_granted: [],
      roles_already_held: [],
      email_sent: true,
      message: "Account created, placed in Airport ops, approved.",
    });
  })
);
beforeAll(() => {
  configureApiClient({ baseURL: BASE });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

it("adds a person in one form and names what was done", async () => {
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <AddStaffDialog />
    </QueryClientProvider>
  );
  fireEvent.click(
    screen.getAllByRole("button", { name: "Add staff" })[0] as HTMLElement
  );
  fireEvent.change(await screen.findByLabelText("Email address"), {
    target: { value: "new@example.com" },
  });
  fireEvent.change(await screen.findByLabelText("Department and grade"), {
    target: { value: "GRADE_ONE" },
  });
  const buttons = screen.getAllByRole("button", { name: "Add staff" });
  fireEvent.click(buttons.at(-1) as HTMLElement);
  await waitFor(() => expect(added).toHaveLength(1));
  expect(added[0]).toMatchObject({
    email: "new@example.com",
    organisation_id: "gaa",
    department_id: "airport_ops",
    grade_id: "GRADE_ONE",
    role_ids: [],
  });
  expect(await screen.findByRole("status")).toHaveTextContent(
    "Account created, placed in Airport ops, approved."
  );
});

const ROLE_ID = "00000000-0000-4000-8000-0000000000a2";

/** Serve one extra role and refuse the first `refusals` saves; returns what was sent. */
function serveRoleNeedingCode(refusals: number) {
  const sent: unknown[] = [];
  server.use(
    http.get(`${BASE}/api/v1/auth/roles`, () =>
      HttpResponse.json({ data: [{ id: ROLE_ID, name: "reader" }], count: 1 })
    ),
    http.post(`${BASE}/api/v1/hr/org/staff`, async ({ request }) => {
      sent.push(await request.json());
      return sent.length <= refusals
        ? HttpResponse.json(
            { detail: "Step-up required", code: "step_up_required" },
            { status: 403 }
          )
        : HttpResponse.json({
            user_id: "00000000-0000-4000-8000-000000000002",
            email: "new@example.com",
            account_created: true,
            approved: true,
            department_id: "airport_ops",
            grade_id: "GRADE_ONE",
            roles_granted: ["reader"],
            roles_already_held: [],
            email_sent: true,
            message: "Account created, granted reader.",
          });
    }),
    http.post(`${BASE}/api/v1/auth/sessions/me/step-up`, () =>
      HttpResponse.json({ step_up_verified_at: "2026-12-21T10:00:00Z" })
    )
  );
  return sent;
}

/** Hold the code check open; returns when it started and how to answer it. */
function holdCodeCheck() {
  const started = vi.fn();
  let answer: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const answered = vi.fn();
  server.use(
    http.post(`${BASE}/api/v1/auth/sessions/me/step-up`, async () => {
      started();
      await held;
      answered();
      return HttpResponse.json({ step_up_verified_at: "2026-12-22T10:00:00Z" });
    })
  );
  return { started, answered, answer: () => answer() };
}

async function fillStaffForm() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <AddStaffDialog />
    </QueryClientProvider>
  );
  fireEvent.click(
    screen.getAllByRole("button", { name: "Add staff" })[0] as HTMLElement
  );
  fireEvent.change(await screen.findByLabelText("Email address"), {
    target: { value: "new@example.com" },
  });
  fireEvent.change(await screen.findByLabelText("Department and grade"), {
    target: { value: "GRADE_ONE" },
  });
  return client;
}

/** Fill the whole form, tick the role and press Add staff; the prompt opens. */
async function addPersonWithRole() {
  await fillStaffForm();
  fireEvent.click(await screen.findByLabelText("reader"));
  fireEvent.click(
    screen.getAllByRole("button", { name: "Add staff" }).at(-1) as HTMLElement
  );
  return screen.findByLabelText("Authenticator code");
}

it("asks for the code when roles are given, then adds the person once", async () => {
  const sent = serveRoleNeedingCode(1);
  fireEvent.change(await addPersonWithRole(), { target: { value: "123456" } });
  fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
  expect(
    await screen.findByText("Done. Account created, granted reader.")
  ).toBeTruthy();
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]);
  expect(sent[1]).toMatchObject({ role_ids: [ROLE_ID] });
  expect(screen.queryByLabelText("Authenticator code")).toBeNull();
});

it("keeps what was typed, and sends nothing more, when the code is cancelled", async () => {
  const sent = serveRoleNeedingCode(1);
  expect(await addPersonWithRole()).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "Cancel this change" }));
  expect(toast.info).toHaveBeenCalledWith(STEP_UP_CANCELLED_MESSAGE);
  expect(document.activeElement).toContainElement(
    screen.getByLabelText("Email address")
  );
  expect(document.body).not.toHaveFocus();
  expect(screen.queryByLabelText("Authenticator code")).toBeNull();
  expect(screen.getByLabelText("Email address")).toHaveValue("new@example.com");
  expect(screen.getByLabelText("Department and grade")).toHaveValue(
    "GRADE_ONE"
  );
  expect(screen.getByLabelText("reader")).toBeChecked();
  expect(sent).toHaveLength(1);
});

it("sends an empty role list when no role is ticked, which needs no code", async () => {
  const sent = serveRoleNeedingCode(0);
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <AddStaffDialog />
    </QueryClientProvider>
  );
  fireEvent.click(
    screen.getAllByRole("button", { name: "Add staff" })[0] as HTMLElement
  );
  fireEvent.change(await screen.findByLabelText("Email address"), {
    target: { value: "new@example.com" },
  });
  fireEvent.change(await screen.findByLabelText("Department and grade"), {
    target: { value: "GRADE_ONE" },
  });
  // Ticked and unticked again: that is no role, not a role to confirm.
  fireEvent.click(await screen.findByLabelText("reader"));
  fireEvent.click(screen.getByLabelText("reader"));
  fireEvent.click(
    screen.getAllByRole("button", { name: "Add staff" }).at(-1) as HTMLElement
  );
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({ role_ids: [] });
  expect(screen.queryByLabelText("Authenticator code")).toBeNull();
});

it("sends only roles still visible at submission and after the code", async () => {
  const sent = serveRoleNeedingCode(1);
  const reviewer = "00000000-0000-4000-8000-0000000000a3";
  const roles = [
    { id: ROLE_ID, name: "reader" },
    { id: reviewer, name: "reviewer" },
    { id: "00000000-0000-4000-8000-0000000000a4", name: "editor" },
  ];
  server.use(
    http.get(`${BASE}/api/v1/auth/roles`, () =>
      HttpResponse.json({ data: roles, count: roles.length })
    )
  );
  const client = await fillStaffForm();
  for (const role of roles) {
    fireEvent.click(await screen.findByLabelText(role.name));
  }
  roles.pop();
  await act(() => client.invalidateQueries());
  await waitFor(() => expect(screen.queryByLabelText("editor")).toBeNull());
  fireEvent.click(
    screen.getAllByRole("button", { name: "Add staff" }).at(-1) as HTMLElement
  );
  const code = await screen.findByLabelText("Authenticator code");
  expect(sent[0]).toMatchObject({ role_ids: [ROLE_ID, reviewer] });
  roles.pop();
  await act(() => client.invalidateQueries());
  await waitFor(() => expect(screen.queryByLabelText("reviewer")).toBeNull());
  fireEvent.change(code, { target: { value: "123456" } });
  fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
  await waitFor(() => expect(sent[1]).toMatchObject({ role_ids: [ROLE_ID] }));
});

it("says so, and stops, when Add staff is refused again after the code", async () => {
  const sent = serveRoleNeedingCode(2);
  fireEvent.change(await addPersonWithRole(), { target: { value: "123456" } });
  fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
  expect(await screen.findByText(STEP_UP_AGAIN_MESSAGE)).toBeTruthy();
  expect(sent).toHaveLength(2);
  expect(screen.queryByLabelText("Authenticator code")).toBeNull();
});

it("says who was not added when the dialog is closed while it waits for the code", async () => {
  const sent = serveRoleNeedingCode(1);
  await addPersonWithRole();
  vi.mocked(toast.info).mockClear();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() =>
    expect(toast.info).toHaveBeenCalledExactlyOnceWith(
      "new@example.com was not added: it needs a fresh two-step check. Start again."
    )
  );
  expect(sent).toHaveLength(1);
});

it("says in a toast who was not added when the dialog was closed before the answer", async () => {
  let answer: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const asked = vi.fn();
  server.use(
    http.post(`${BASE}/api/v1/hr/org/staff`, async () => {
      asked();
      await held;
      return HttpResponse.json(
        { detail: "This grade is not in use" },
        { status: 409 }
      );
    })
  );
  await fillStaffForm();
  fireEvent.click(
    screen.getAllByRole("button", { name: "Add staff" }).at(-1) as HTMLElement
  );
  await waitFor(() => expect(asked).toHaveBeenCalledOnce());
  vi.mocked(toast.error).mockClear();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  answer();
  await waitFor(() => expect(toast.error).toHaveBeenCalledOnce());
  const [words] = vi.mocked(toast.error).mock.calls[0] ?? [];
  expect(words).toContain("new@example.com: ");
  expect(words).toContain("This grade is not in use");
});

const NOT_KNOWN =
  "It is not known whether this was saved: something went wrong. Check the person in Users before you try again.";

it("says that the result is not known, and reads the lists again, when no answer came", async () => {
  const lists = vi.fn();
  server.use(
    http.get(`${BASE}/api/v1/auth/roles`, () => {
      lists();
      return HttpResponse.json({ data: [], count: 0 });
    }),
    http.post(
      `${BASE}/api/v1/hr/org/staff`,
      () => new HttpResponse(null, { status: 502 })
    )
  );
  await fillStaffForm();
  await waitFor(() => expect(lists).toHaveBeenCalledOnce());
  fireEvent.click(
    screen.getAllByRole("button", { name: "Add staff" }).at(-1) as HTMLElement
  );
  expect(await screen.findByText(NOT_KNOWN)).toHaveAttribute("role", "alert");
  await waitFor(() => expect(lists).toHaveBeenCalledTimes(2));
  expect(screen.getByLabelText("Email address")).toHaveValue("new@example.com");
});

it("starts a first reading anew that is still under way when somebody is added", async () => {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const lists = vi.fn();
  server.use(
    http.get(`${BASE}/api/v1/auth/roles`, async () => {
      lists();
      if (lists.mock.calls.length === 1) await held;
      return HttpResponse.json({ data: [], count: 0 });
    })
  );
  await fillStaffForm();
  await waitFor(() => expect(lists).toHaveBeenCalledOnce());
  fireEvent.click(
    screen.getAllByRole("button", { name: "Add staff" }).at(-1) as HTMLElement
  );
  await waitFor(() => expect(lists).toHaveBeenCalledTimes(2));
  release();
});

it("says in a toast for whom the result is not known when the dialog was closed", async () => {
  let answer: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const asked = vi.fn();
  server.use(
    http.post(`${BASE}/api/v1/hr/org/staff`, async () => {
      asked();
      await held;
      return HttpResponse.error();
    })
  );
  await fillStaffForm();
  fireEvent.click(
    screen.getAllByRole("button", { name: "Add staff" }).at(-1) as HTMLElement
  );
  await waitFor(() => expect(asked).toHaveBeenCalledOnce());
  vi.mocked(toast.error).mockClear();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  answer();
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(
      `new@example.com: ${NOT_KNOWN}`
    )
  );
});

it("says what is wrong with the address, and sends nothing", async () => {
  added.length = 0;
  await fillStaffForm();
  fireEvent.change(screen.getByLabelText("Email address"), {
    target: { value: "new@example" },
  });
  fireEvent.click(
    screen.getAllByRole("button", { name: "Add staff" }).at(-1) as HTMLElement
  );
  const said = await screen.findByRole("alert");
  expect(said.textContent).toBe("email: Invalid email address");
  expect(added).toHaveLength(0);
});

it("says in a toast who was added when the dialog was closed before the answer", async () => {
  let answer: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const asked = vi.fn();
  server.use(
    http.post(`${BASE}/api/v1/hr/org/staff`, async () => {
      asked();
      await held;
      return HttpResponse.json({ message: "Account created, approved." });
    })
  );
  await fillStaffForm();
  fireEvent.click(
    screen.getAllByRole("button", { name: "Add staff" }).at(-1) as HTMLElement
  );
  await waitFor(() => expect(asked).toHaveBeenCalledOnce());
  vi.mocked(toast.success).mockClear();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  answer();
  await waitFor(() =>
    expect(toast.success).toHaveBeenCalledExactlyOnceWith(
      "new@example.com: Account created, approved."
    )
  );
});

it("adds nobody when the dialog is closed while the code is being checked", async () => {
  const sent = serveRoleNeedingCode(1);
  const check = holdCodeCheck();
  fireEvent.change(await addPersonWithRole(), { target: { value: "123456" } });
  fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
  await waitFor(() => expect(check.started).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  check.answer();
  await waitFor(() => expect(check.answered).toHaveBeenCalledOnce());
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(sent).toHaveLength(1);
});

it("adds nobody when the code is accepted while the closed dialog still fades out", async () => {
  // The test page knows no animations. One that never ends keeps the closed dialog there.
  Object.defineProperty(HTMLElement.prototype, "getAnimations", {
    configurable: true,
    value: () => [{ effect: null, finished: new Promise(() => undefined) }],
  });
  try {
    const sent = serveRoleNeedingCode(1);
    const check = holdCodeCheck();
    fireEvent.change(await addPersonWithRole(), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
    await waitFor(() => expect(check.started).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    check.answer();
    await waitFor(() => expect(check.answered).toHaveBeenCalledOnce());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByText("One step:", { exact: false })).toBeInTheDocument();
    expect(sent).toHaveLength(1);
  } finally {
    Reflect.deleteProperty(HTMLElement.prototype, "getAnimations");
  }
});

it("locks the form while its code is asked for, and unlocks it on cancel", async () => {
  const sent = serveRoleNeedingCode(1);
  await addPersonWithRole();
  const fields = ["Email address", "Department and grade", "reader"];
  for (const name of fields) expect(screen.getByLabelText(name)).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Cancel this change" }));
  for (const name of fields) expect(screen.getByLabelText(name)).toBeEnabled();
  expect(sent).toHaveLength(1);
});

it("locks the form while the first request is still running", async () => {
  const sent = serveRoleNeedingCode(1);
  let answer: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  server.use(
    http.post(`${BASE}/api/v1/hr/org/staff`, async ({ request }) => {
      sent.push(await request.json());
      await held;
      return HttpResponse.json(
        { detail: "Step-up required", code: "step_up_required" },
        { status: 403 }
      );
    })
  );
  const prompt = addPersonWithRole();
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(screen.getByLabelText("reader")).toBeDisabled();
  answer();
  await prompt;
  expect(screen.getByLabelText("reader")).toBeDisabled();
});

it.each([
  ["the person was added", 200, /^Done\./u],
  ["nobody was added", 409, "This person was added by someone else; retry"],
])(
  "gives the keyboard its place back when %s without a code",
  async (_, status, said) => {
    serveRoleNeedingCode(0);
    let answer: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    server.use(
      http.post(`${BASE}/api/v1/hr/org/staff`, async () => {
        await held;
        return HttpResponse.json(
          status === 200
            ? { message: "Account created." }
            : { detail: said, code: "conflict" },
          { status }
        );
      })
    );
    await fillStaffForm();
    const button = screen
      .getAllByRole("button", { name: "Add staff" })
      .at(-1) as HTMLElement;
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(button).toBeDisabled());
    // A browser does this by itself when a button is locked; jsdom does not.
    button.blur();
    expect(document.body).toHaveFocus();
    const shown: unknown[] = [];
    Element.prototype.scrollIntoView = function scrollIntoView() {
      shown.push(this);
    };
    onTestFinished(() => {
      Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    });
    answer();
    expect(shown).toEqual([await screen.findByText(said)]);
    expect(document.body).not.toHaveFocus();
    expect(document.activeElement).toContainElement(
      screen.getByLabelText("Email address")
    );
  }
);

it("tells the administrator what to do when the address is not confirmed yet", async () => {
  serveRoleNeedingCode(0);
  server.use(
    http.post(`${BASE}/api/v1/hr/org/staff`, () =>
      HttpResponse.json(
        {
          code: "email_verification_required",
          detail:
            "email_verification_required: verify your email address before you receive a staff role",
        },
        { status: 403 }
      )
    )
  );
  await fillStaffForm();
  fireEvent.click(await screen.findByLabelText("reader"));
  fireEvent.click(
    screen.getAllByRole("button", { name: "Add staff" }).at(-1) as HTMLElement
  );
  const said = await screen.findByRole("alert");
  expect(said).toHaveTextContent(
    "Nothing was saved. new@example.com is not confirmed yet"
  );
  expect(said).toHaveTextContent("Untick the other roles and save again.");
  expect(said).not.toHaveTextContent("email_verification_required");
  expect(said).not.toHaveTextContent("your email");
  expect(screen.getByLabelText("reader")).toBeChecked();
});

it("ends the change when another organisation is chosen", async () => {
  const sent = serveRoleNeedingCode(1);
  server.use(
    http.get(`${BASE}/api/v1/hr/organisations`, () =>
      HttpResponse.json([
        { id: "gaa", code: "gaa", name: "GAA" },
        { id: "other", code: "other", name: "Other" },
      ])
    )
  );
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <AddStaffDialog />
    </QueryClientProvider>
  );
  fireEvent.click(
    screen.getAllByRole("button", { name: "Add staff" })[0] as HTMLElement
  );
  // Both organisations' grades are loaded, so the form shows at once on a change.
  const organisation = await screen.findByLabelText("Organisation");
  fireEvent.change(organisation, { target: { value: "gaa" } });
  await screen.findByLabelText("Email address");
  fireEvent.change(organisation, { target: { value: "other" } });
  fireEvent.change(await screen.findByLabelText("Email address"), {
    target: { value: "new@example.com" },
  });
  fireEvent.change(screen.getByLabelText("Department and grade"), {
    target: { value: "GRADE_ONE" },
  });
  fireEvent.click(await screen.findByLabelText("reader"));
  fireEvent.click(
    screen.getAllByRole("button", { name: "Add staff" }).at(-1) as HTMLElement
  );
  await screen.findByLabelText("Authenticator code");
  fireEvent.change(organisation, { target: { value: "gaa" } });
  expect(screen.queryByLabelText("Authenticator code")).toBeNull();
  expect(screen.getByLabelText("Email address")).toHaveValue("");
  expect(sent).toHaveLength(1);
});

it("offers roles from every page, and says when they cannot be loaded", async () => {
  let working = false;
  server.use(
    http.get(`${BASE}/api/v1/auth/roles`, ({ request }) => {
      if (!working) return HttpResponse.json({}, { status: 503 });
      const second = new URL(request.url).searchParams.get("page") === "2";
      return HttpResponse.json({
        data: second
          ? [{ id: ROLE_ID, name: "reader" }]
          : Array.from({ length: 100 }, (_, i) => ({
              id: `role-${i}`,
              name: `role-${i}`,
            })),
        count: 101,
      });
    })
  );
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <AddStaffDialog />
    </QueryClientProvider>
  );
  fireEvent.click(
    screen.getAllByRole("button", { name: "Add staff" })[0] as HTMLElement
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Not all roles could be loaded."
  );
  working = true;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByLabelText("reader")).toBeInTheDocument();
  expect(screen.queryByRole("alert")).toBeNull();
});

/** 101 roles, the ticked one alone on page 2, which can stop answering. */
function serveTwoPagesOfRoles() {
  const state = { broken: false };
  server.use(
    http.get(`${BASE}/api/v1/auth/roles`, ({ request }) => {
      const second = new URL(request.url).searchParams.get("page") === "2";
      if (second && state.broken) return HttpResponse.json({}, { status: 503 });
      return HttpResponse.json({
        data: second
          ? [{ id: ROLE_ID, name: "reader" }]
          : Array.from({ length: 100 }, (_, i) => ({
              id: `role-${i}`,
              name: `role-${i}`,
            })),
        count: 101,
      });
    })
  );
  return state;
}

it("adds nobody when a ticked role could not be loaded again", async () => {
  const sent = serveRoleNeedingCode(0);
  const roles = serveTwoPagesOfRoles();
  const client = await fillStaffForm();
  fireEvent.click(await screen.findByLabelText("reader"));
  roles.broken = true;
  await act(() => client.invalidateQueries());
  await waitFor(() => expect(screen.queryByLabelText("reader")).toBeNull());
  const save = screen
    .getAllByRole("button", { name: "Add staff" })
    .at(-1) as HTMLElement;
  fireEvent.click(save);
  expect(
    await screen.findByText(
      "Nobody was added. A role that you ticked is missing here, because not all roles could be loaded. Load the roles again, then save once more."
    )
  ).toBeVisible();
  expect(sent).toHaveLength(0);
  roles.broken = false;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByLabelText("reader")).toBeChecked();
  fireEvent.click(save);
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({ role_ids: [ROLE_ID] });
});

it("keeps the keyboard on Try again while the roles are read again", async () => {
  let answer: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  let reads = 0;
  server.use(
    http.get(`${BASE}/api/v1/auth/roles`, async () => {
      reads += 1;
      if (reads <= 2) return HttpResponse.json({}, { status: 503 });
      await held;
      return HttpResponse.json({
        data: [{ id: ROLE_ID, name: "reader" }],
        count: 1,
      });
    })
  );
  await fillStaffForm();
  const button = await screen.findByRole("button", { name: "Try again" });
  button.focus();
  fireEvent.click(button);
  await waitFor(() => expect(reads).toBe(3));
  expect(button).toHaveFocus();
  answer();
  expect(await screen.findByLabelText("reader")).toBeInTheDocument();
});
