import { configureApiClient } from "@barrelsgd/api-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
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
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

import { SecurityUrlProvider } from "@/components/users/security-url";
import {
  STEP_UP_AGAIN_MESSAGE,
  STEP_UP_CANCELLED_MESSAGE,
} from "@/components/users/superuser-action-error";
import { catalogue, grants, staffList } from "@/lib/janitorial/test-fixtures";
import { groupGrants, StaffManager } from "./staff-manager";

const NO_BUILDING_AT_ALL = /^No building is assigned to you\./u;
const LOCK_NOTE = "Photos already exist";
const PASSKEY = /passkey/iu;
const EDIT = /^Edit /u;
const BASE = "http://localhost";
let received: unknown;
let revoked: string | undefined;
let linked: unknown;
let renamed: unknown;
const server = setupServer(
  http.post(`${BASE}/api/v1/janitorial/staff`, async ({ request }) => {
    received = await request.json();
    return HttpResponse.json(staffList.staff[0], { status: 201 });
  }),
  http.patch(
    `${BASE}/api/v1/janitorial/contractors/:id`,
    async ({ request }) => {
      renamed = await request.json();
      return HttpResponse.json({ ...staffList.contractors[0], revision: 4 });
    }
  ),
  http.put(
    `${BASE}/api/v1/janitorial/contractors/:id/organisation`,
    async ({ request }) => {
      linked = await request.json();
      return HttpResponse.json({ ...staffList.contractors[0], revision: 3 });
    }
  ),
  http.post(`${BASE}/api/v1/janitorial/grants/:id/revoke`, ({ params }) => {
    revoked = String(params.id);
    return new HttpResponse(null, { status: 204 });
  })
);

beforeAll(() => {
  configureApiClient({ baseURL: BASE });
  server.listen({ onUnhandledRequest: "error" });
});
afterAll(() => server.close());
afterEach(() => {
  server.resetHandlers();
  renamed = undefined;
  received = undefined;
  revoked = undefined;
  linked = undefined;
  router.refresh.mockClear();
});

function renderManager(contractors = staffList.contractors) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SecurityUrlProvider url="https://auth.example.com/security">
        <StaffManager
          buildings={catalogue.buildings}
          canManageScope
          canManageStaff
          contractors={contractors}
          grants={grants}
          hasBuilding
          shiftsOnly={false}
          staff={staffList.staff}
        />
      </SecurityUrlProvider>
    </QueryClientProvider>
  );
}

const needsCode = () =>
  HttpResponse.json(
    { detail: "Step-up required", code: "step_up_required" },
    { status: 403 }
  );
const goodCode = http.post(`${BASE}/api/v1/auth/sessions/me/step-up`, () =>
  HttpResponse.json({ step_up_verified_at: "2026-12-22T10:00:00Z" })
);

/** Refuse the first `refusals` grants until a code is given; returns what was sent. */
function serveGrantsNeedingCode(refusals: number) {
  const sent: unknown[] = [];
  server.use(
    http.post(`${BASE}/api/v1/janitorial/grants`, async ({ request }) => {
      sent.push(await request.json());
      return sent.length <= refusals
        ? needsCode()
        : HttpResponse.json(grants, { status: 201 });
    }),
    goodCode
  );
  return sent;
}

/** Give one person the Control Tower and press Grant access. */
function grantControlTower() {
  renderManager();
  fireEvent.click(screen.getByRole("button", { name: "Grant buildings" }));
  fireEvent.change(screen.getByLabelText("Barrels Login email"), {
    target: { value: "sam@gaa.example.com" },
  });
  fireEvent.click(screen.getByRole("checkbox", { name: "Control Tower" }));
  fireEvent.click(screen.getByRole("button", { name: "Grant access" }));
}

const codeField = () => screen.findByLabelText("Authenticator code");

async function giveCode() {
  fireEvent.change(await codeField(), { target: { value: "123456" } });
  fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
}

const GRANT = { email: "sam@gaa.example.com", buildingIds: [3] };

describe("Grant buildings when a code is needed", () => {
  it("asks for the code, then grants once and closes", async () => {
    const success = vi.spyOn(toast, "success");
    const sent = serveGrantsNeedingCode(1);
    grantControlTower();
    await giveCode();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent).toEqual([GRANT, GRANT]);
    expect(success).toHaveBeenCalledExactlyOnceWith("Access granted");
    success.mockRestore();
  });

  it("locks what will be sent, and keeps it when the code is cancelled", async () => {
    const info = vi.spyOn(toast, "info");
    const sent = serveGrantsNeedingCode(1);
    grantControlTower();
    expect(await codeField()).toHaveFocus();
    expect(
      screen.queryByRole("button", { name: "Use your passkey" })
    ).toBeNull();
    expect(screen.queryByText(PASSKEY)).toBeNull();
    const email = screen.getByLabelText("Barrels Login email");
    const tower = screen.getByRole("checkbox", { name: "Control Tower" });
    expect(email).toBeDisabled();
    expect(screen.getByRole("button", { name: "Grant access" })).toBeDisabled();
    fireEvent.click(tower);
    expect(tower).toBeChecked();

    fireEvent.click(screen.getByRole("button", { name: "Cancel this change" }));
    expect(info).toHaveBeenCalledExactlyOnceWith(STEP_UP_CANCELLED_MESSAGE);
    expect(screen.queryByLabelText("Authenticator code")).toBeNull();
    expect(screen.getByRole("dialog")).toHaveFocus();
    expect(email).toBeEnabled();
    expect(email).toHaveValue("sam@gaa.example.com");
    expect(tower).toBeChecked();
    expect(sent).toEqual([GRANT]);
    info.mockRestore();
  });

  it("grants nothing when the dialog is closed while the code is checked", async () => {
    const sent = serveGrantsNeedingCode(1);
    const started = vi.fn();
    const answered = vi.fn();
    let answer: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    server.use(
      http.post(`${BASE}/api/v1/auth/sessions/me/step-up`, async () => {
        started();
        await held;
        answered();
        return HttpResponse.json({
          step_up_verified_at: "2026-12-22T10:00:00Z",
        });
      })
    );
    grantControlTower();
    await giveCode();
    await waitFor(() => expect(started).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    answer();
    await waitFor(() => expect(answered).toHaveBeenCalledOnce());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sent).toEqual([GRANT]);
  });

  it("says so, and stops, when it is refused again after the code", async () => {
    const sent = serveGrantsNeedingCode(2);
    grantControlTower();
    await giveCode();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      STEP_UP_AGAIN_MESSAGE
    );
    expect(screen.queryByLabelText("Authenticator code")).toBeNull();
    expect(sent).toHaveLength(2);
  });

  it.each([
    ["again for a code", needsCode, STEP_UP_AGAIN_MESSAGE],
    [
      "for another reason",
      () => HttpResponse.json({ detail: "Unknown account" }, { status: 404 }),
      "Unknown account",
    ],
    [
      "for want of two-step sign-in",
      () =>
        HttpResponse.json(
          { detail: "Sign in again with your authenticator" },
          { status: 403 }
        ),
      "This change was not made. It needs a sign-in with your authenticator code.",
    ],
  ])(
    "says so on the page when it is refused %s after the dialog was closed",
    async (_, refusal, words) => {
      const error = vi.spyOn(toast, "error");
      const second = vi.fn();
      let answer: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        answer = resolve;
      });
      let sent = 0;
      server.use(
        http.post(`${BASE}/api/v1/janitorial/grants`, async () => {
          sent += 1;
          if (sent === 1) return needsCode();
          second();
          await held;
          return refusal();
        }),
        goodCode
      );
      grantControlTower();
      await giveCode();
      await waitFor(() => expect(second).toHaveBeenCalledOnce());
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      answer();
      await waitFor(() => expect(error).toHaveBeenCalledExactlyOnceWith(words));
      error.mockRestore();
    }
  );
});

const REMOVE = "Remove Control Tower from Sam Supervisor";

/** Refuse the first `refusals` removals until a code is given; counts them. */
function serveRemovalNeedingCode(refusals: number) {
  const sent: string[] = [];
  server.use(
    http.post(`${BASE}/api/v1/janitorial/grants/:id/revoke`, ({ params }) => {
      sent.push(String(params.id));
      return sent.length <= refusals
        ? needsCode()
        : new HttpResponse(null, { status: 204 });
    }),
    goodCode
  );
  return sent;
}

describe("Removing a building when a code is needed", () => {
  it("says which one the code is for, then removes it once", async () => {
    const success = vi.spyOn(toast, "success");
    const sent = serveRemovalNeedingCode(1);
    renderManager();
    fireEvent.click(screen.getByRole("button", { name: REMOVE }));
    await codeField();
    expect(
      screen.getByText("Removing Control Tower from Sam Supervisor.")
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: REMOVE })).toBeDisabled();
    expect(screen.queryByText(PASSKEY)).toBeNull();
    await giveCode();
    await waitFor(() =>
      expect(success).toHaveBeenCalledExactlyOnceWith(
        "Control Tower access removed"
      )
    );
    expect(sent).toEqual([grants[0]?.id, grants[0]?.id]);
    expect(screen.queryByLabelText("Authenticator code")).toBeNull();
    success.mockRestore();
  });

  it("lets nobody grant buildings while the removal is being sent", async () => {
    let answer: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    server.use(
      http.post(`${BASE}/api/v1/janitorial/grants/:id/revoke`, async () => {
        await held;
        return new HttpResponse(null, { status: 204 });
      })
    );
    renderManager();
    const grant = screen.getByRole("button", { name: "Grant buildings" });
    fireEvent.click(screen.getByRole("button", { name: REMOVE }));
    await waitFor(() => expect(grant).toBeDisabled());
    answer();
    await waitFor(() => expect(grant).toBeEnabled());
  });

  it("removes nothing when the code is cancelled", async () => {
    const sent = serveRemovalNeedingCode(1);
    renderManager();
    fireEvent.click(screen.getByRole("button", { name: REMOVE }));
    expect(await codeField()).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Cancel this change" }));
    expect(screen.queryByLabelText("Authenticator code")).toBeNull();
    expect(
      screen.getByRole("region", { name: "Building grants" })
    ).toHaveFocus();
    expect(screen.getByRole("button", { name: REMOVE })).toBeEnabled();
    expect(sent).toHaveLength(1);
  });

  it("ends, and says so, when buildings are granted instead", async () => {
    const info = vi.spyOn(toast, "info");
    const sent = serveRemovalNeedingCode(1);
    renderManager();
    fireEvent.click(screen.getByRole("button", { name: REMOVE }));
    await codeField();
    fireEvent.click(screen.getByRole("button", { name: "Grant buildings" }));
    expect(info).toHaveBeenCalledExactlyOnceWith(STEP_UP_CANCELLED_MESSAGE);
    expect(screen.getByLabelText("Barrels Login email")).toBeInTheDocument();
    expect(screen.queryByLabelText("Authenticator code")).toBeNull();
    expect(sent).toHaveLength(1);
    info.mockRestore();
  });

  it("says so, and stops, when it is refused again after the code", async () => {
    const error = vi.spyOn(toast, "error");
    const sent = serveRemovalNeedingCode(2);
    renderManager();
    fireEvent.click(screen.getByRole("button", { name: REMOVE }));
    await giveCode();
    await waitFor(() =>
      expect(error).toHaveBeenCalledExactlyOnceWith(STEP_UP_AGAIN_MESSAGE)
    );
    expect(sent).toHaveLength(2);
    error.mockRestore();
  });
});

const [CLEANCO] = staffList.contractors as [
  (typeof staffList.contractors)[number],
];

/** Open the contractor, change what is given, and press Save. */
function editContractor({
  active,
  contractor = CLEANCO,
  name,
  organisation,
}: {
  active?: boolean;
  contractor?: typeof CLEANCO;
  name?: string;
  organisation?: string;
}) {
  renderManager([contractor]);
  fireEvent.click(screen.getByRole("button", { name: "Edit CleanCo Ltd" }));
  if (name !== undefined) {
    fireEvent.change(screen.getByLabelText("Company name"), {
      target: { value: name },
    });
  }
  if (organisation !== undefined) {
    fireEvent.change(screen.getByLabelText("Organisation (slug)"), {
      target: { value: organisation },
    });
  }
  if (active !== undefined && active !== contractor.active) {
    fireEvent.click(screen.getByRole("checkbox", { name: "Active" }));
  }
  fireEvent.click(screen.getByRole("button", { name: "Save contractor" }));
}

describe("What one save of a contractor changes", () => {
  const LINKED = { ...CLEANCO, organisationSlug: "cleanco" };
  const OFF = { ...CLEANCO, active: false };
  const NEW_NAME = "CleanCo Grenada";
  const ALONE = "Nothing was saved. Save the organisation on its own";
  const REMOVED =
    "Nothing was saved. The organisation can be changed here, not removed.";

  it.each([
    ["nothing", {}, { name: "CleanCo Ltd", active: true }],
    ["the name", { name: NEW_NAME }, { name: NEW_NAME, active: true }],
    ["Active off", { active: false }, { name: "CleanCo Ltd", active: false }],
    [
      "Active on",
      { active: true, contractor: OFF },
      { name: "CleanCo Ltd", active: true },
    ],
    [
      "the name and Active",
      { name: NEW_NAME, active: false },
      { name: NEW_NAME, active: false },
    ],
    [
      "the name, with spaces around the same organisation",
      { name: NEW_NAME, organisation: " cleanco ", contractor: LINKED },
      { name: NEW_NAME, active: true },
    ],
  ])("sends one request, without the link: %s", async (_, change, body) => {
    editContractor(change);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(renamed).toEqual({ ...body, expectedRevision: 1 });
    expect(linked).toBeUndefined();
  });

  it.each([
    ["the first organisation", { organisation: "cleanco" }, "cleanco"],
    [
      "another organisation",
      { organisation: "other", contractor: LINKED },
      "other",
    ],
    [
      "the organisation, with spaces around the same name",
      { name: " CleanCo Ltd ", organisation: "cleanco" },
      "cleanco",
    ],
    [
      "the organisation of a company that is off",
      { organisation: "cleanco", contractor: OFF },
      "cleanco",
    ],
  ])("sends one request, only the link: %s", async (_, change, slug) => {
    editContractor(change);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(linked).toEqual({ organisationSlug: slug, expectedRevision: 1 });
    expect(renamed).toBeUndefined();
  });

  it.each([
    [
      "the organisation and the name",
      { name: NEW_NAME, organisation: "cleanco" },
      ALONE,
    ],
    [
      "the organisation and Active off",
      { active: false, organisation: "cleanco" },
      ALONE,
    ],
    [
      "the organisation and Active on",
      { active: true, organisation: "cleanco", contractor: OFF },
      ALONE,
    ],
    [
      "all three",
      { active: false, name: NEW_NAME, organisation: "cleanco" },
      ALONE,
    ],
    [
      "no organisation any more",
      { organisation: " ", contractor: LINKED },
      REMOVED,
    ],
    [
      "no organisation any more, and the name",
      { name: NEW_NAME, organisation: "", contractor: LINKED },
      REMOVED,
    ],
    ["a blank name", { name: "   " }, "Enter the company name."],
    [
      "a blank name and the organisation",
      { name: "   ", organisation: "cleanco" },
      "Enter the company name.",
    ],
  ])("sends nothing and says why: %s", async (_, change, words) => {
    editContractor(change);
    expect(await screen.findByRole("alert")).toHaveTextContent(words);
    expect(linked).toBeUndefined();
    expect(renamed).toBeUndefined();
    expect(router.refresh).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: "Save contractor" })
    ).toBeEnabled();
  });

  it("says why the organisation was refused, and saves nothing", async () => {
    server.use(
      http.put(`${BASE}/api/v1/janitorial/contractors/:id/organisation`, () =>
        HttpResponse.json({ detail: "Already used" }, { status: 409 })
      )
    );
    editContractor({ organisation: "cleanco" });
    expect(await screen.findByRole("alert")).toHaveTextContent("Already used");
    expect(renamed).toBeUndefined();
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("leaves the next dialog open when an earlier save succeeds late", async () => {
    const success = vi.spyOn(toast, "success");
    const started = vi.fn();
    let answer: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    server.use(
      http.patch(`${BASE}/api/v1/janitorial/contractors/:id`, async () => {
        started();
        await held;
        return HttpResponse.json({ ...CLEANCO, revision: 2 });
      })
    );
    editContractor({ name: NEW_NAME });
    await waitFor(() => expect(started).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Add staff member" }));
    const email = screen.getByLabelText("Barrels Login email");
    fireEvent.change(email, { target: { value: "new@cleanco.example.com" } });
    answer();
    await waitFor(() =>
      expect(success).toHaveBeenCalledExactlyOnceWith("Contractor saved")
    );
    expect(router.refresh).toHaveBeenCalledOnce();
    expect(screen.getByLabelText("Barrels Login email")).toHaveValue(
      "new@cleanco.example.com"
    );
    success.mockRestore();
  });
});

describe("A contractor's organisation when a code is needed", () => {
  function link() {
    let links = 0;
    server.use(
      http.put(
        `${BASE}/api/v1/janitorial/contractors/:id/organisation`,
        async ({ request }) => {
          links += 1;
          if (links === 1) return needsCode();
          linked = await request.json();
          return HttpResponse.json({
            ...CLEANCO,
            organisationSlug: "cleanco",
            revision: 2,
          });
        }
      ),
      goodCode
    );
    editContractor({ organisation: "cleanco" });
  }

  it("saves nothing when the code is cancelled, and keeps it on screen", async () => {
    link();
    await codeField();
    fireEvent.click(screen.getByRole("button", { name: "Cancel this change" }));
    expect(screen.getByLabelText("Organisation (slug)")).toHaveValue("cleanco");
    expect(linked).toBeUndefined();
    expect(renamed).toBeUndefined();
  });

  it("saves the link after the code, and nothing else", async () => {
    link();
    await giveCode();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(linked).toEqual({
      organisationSlug: "cleanco",
      expectedRevision: 1,
    });
    expect(renamed).toBeUndefined();
  });
});

const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

function openStaffMember() {
  renderManager();
  const [edit] = screen
    .getAllByRole("button", { name: EDIT })
    .filter((button) => button.closest("table"));
  fireEvent.click(edit as HTMLElement);
}

/** Every save and removal on this screen: its request, and the words it ends with. */
const SAVES: {
  /** Asks a superuser for a code. */
  guarded: boolean;
  method: "patch" | "post" | "put";
  path: string;
  start: () => void;
  success: string;
  /** What the message calls it. */
  what: string;
}[] = [
  {
    what: "“Grant buildings” was saved",
    guarded: true,
    method: "post",
    path: "grants",
    start: grantControlTower,
    success: "Access granted",
  },
  {
    what: "the removal of Control Tower from Sam Supervisor was saved",
    guarded: true,
    method: "post",
    path: "grants/:id/revoke",
    start: () => {
      renderManager();
      press(REMOVE);
    },
    success: "Control Tower access removed",
  },
  {
    what: "“Add contractor” was saved",
    guarded: true,
    method: "post",
    path: "contractors",
    start: () => {
      renderManager();
      press("Add contractor");
      type("Company name", "Shine Ltd");
      type("Organisation (slug)", "shine");
      press("Save contractor");
    },
    success: "Contractor saved",
  },
  {
    what: "“Edit contractor” was saved",
    guarded: true,
    method: "put",
    path: "contractors/:id/organisation",
    start: () => editContractor({ organisation: "cleanco" }),
    success: "Contractor saved",
  },
  {
    what: "“Edit contractor” was saved",
    guarded: false,
    method: "patch",
    path: "contractors/:id",
    start: () => editContractor({ name: "CleanCo Grenada" }),
    success: "Contractor saved",
  },
  {
    what: "“Edit contractor” was saved",
    guarded: true,
    method: "patch",
    path: "contractors/:id",
    start: () => editContractor({ active: false }),
    success: "Contractor saved",
  },
  {
    what: "“Add contractor” was saved",
    guarded: false,
    method: "post",
    path: "contractors",
    start: () => {
      renderManager();
      press("Add contractor");
      type("Company name", "Shine Ltd");
      press("Save contractor");
    },
    success: "Contractor saved",
  },
  {
    what: "“Add staff member” was saved",
    guarded: true,
    method: "post",
    path: "staff",
    start: () => {
      renderManager();
      press("Add staff member");
      type("Barrels Login email", "new@cleanco.example.com");
      press("Save");
    },
    success: "Staff member saved",
  },
  {
    what: "“Edit staff member” was saved",
    guarded: false,
    method: "patch",
    path: "staff/:id",
    start: () => {
      openStaffMember();
      press("Save");
    },
    success: "Staff member saved",
  },
  {
    what: "“Edit staff member” was saved",
    guarded: true,
    method: "patch",
    path: "staff/:id",
    start: () => {
      openStaffMember();
      fireEvent.click(screen.getByRole("checkbox", { name: "Active" }));
      press("Save");
    },
    success: "Staff member saved",
  },
];
const NAMED = SAVES.map(
  (save) =>
    [
      `${save.method} ${save.path}${save.guarded ? " (asks for a code)" : ""}`,
      save,
    ] as const
);
const lost = () => HttpResponse.error();
const saved = () => HttpResponse.json({}, { status: 200 });
const failed = () =>
  HttpResponse.json({ detail: "Internal Server Error" }, { status: 500 });
const refused = () =>
  HttpResponse.json({ detail: "Changed by somebody else" }, { status: 409 });
const notKnown = (what: string) =>
  `It is not known whether ${what}: something went wrong. Check the list before you try again.`;

/** Gives each request the next answer, and the last one from then on. */
function serve(
  { method, path }: (typeof SAVES)[number],
  ...answers: (() => Response | Promise<Response>)[]
) {
  const sent = vi.fn();
  server.use(
    http[method](`${BASE}/api/v1/janitorial/${path}`, () => {
      sent();
      const answer = answers[sent.mock.calls.length - 1] ?? answers.at(-1);
      return (answer as () => Response)();
    }),
    goodCode
  );
  return sent;
}

describe("How each save and removal ends", () => {
  function spies() {
    return {
      error: vi.spyOn(toast, "error"),
      success: vi.spyOn(toast, "success"),
    };
  }
  let toasts: ReturnType<typeof spies>;
  beforeEach(() => {
    toasts = spies();
  });
  afterEach(() => {
    toasts.error.mockRestore();
    toasts.success.mockRestore();
  });

  /** In the dialog, or in a toast for a removal: that has no dialog. */
  async function isSaid(words: string) {
    await waitFor(() => {
      const shown = screen.queryByRole("alert")?.textContent;
      expect([shown, ...toasts.error.mock.calls.flat()]).toContain(words);
    });
    expect(toasts.success).not.toHaveBeenCalled();
  }

  it.each(NAMED)("%s: says that it was saved", async (_, save) => {
    const sent = serve(save, saved);
    save.start();
    await waitFor(() =>
      expect(toasts.success).toHaveBeenCalledExactlyOnceWith(save.success)
    );
    expect(sent).toHaveBeenCalledOnce();
    expect(router.refresh).toHaveBeenCalledOnce();
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it.each(NAMED)("%s: keeps the words of a refusal", async (_, save) => {
    serve(save, refused);
    save.start();
    await isSaid("Changed by somebody else");
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it.each(
    NAMED.flatMap(([name, save]) => [
      [name, "the answer is lost", save, lost] as const,
      [name, "the server fails", save, failed] as const,
    ])
  )("%s: is not known when %s", async (_, __, save, answer) => {
    const sent = serve(save, answer);
    save.start();
    await isSaid(notKnown(save.what));
    expect(router.refresh).toHaveBeenCalledOnce();
    expect(sent).toHaveBeenCalledOnce();
  });

  it.each(
    NAMED.filter(([, save]) => save.guarded).flatMap(([name, save]) => [
      [name, "the answer is lost", save, lost] as const,
      [name, "the server fails", save, failed] as const,
    ])
  )("%s: is not known when %s after the code", async (_, __, save, answer) => {
    const sent = serve(save, needsCode, answer);
    save.start();
    await giveCode();
    await isSaid(notKnown(save.what));
    // Once by the code form when the code is good, and once after the answer.
    expect(router.refresh).toHaveBeenCalledTimes(2);
    expect(router.refresh.mock.invocationCallOrder[1]).toBeGreaterThan(
      sent.mock.invocationCallOrder[1] as number
    );
    expect(sent).toHaveBeenCalledTimes(2);
  });

  it.each(
    NAMED.flatMap(([name, save]) => [
      [name, "saved", save, saved, save.success, "success", 1] as const,
      [
        name,
        "refused",
        save,
        refused,
        "Changed by somebody else",
        "error",
        0,
      ] as const,
      [
        name,
        "refused for want of two-step sign-in",
        save,
        () =>
          HttpResponse.json(
            { detail: "Sign in again with your authenticator" },
            { status: 403 }
          ),
        "This change was not made. It needs a sign-in with your authenticator code.",
        "error",
        0,
      ] as const,
      [name, "lost", save, lost, notKnown(save.what), "error", 1] as const,
    ])
  )(
    "%s: is said on the page when it is %s after the screen was left",
    async (_, __, save, answer, words, kind, refreshes) => {
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const sent = serve(save, async () => {
        await held;
        return answer();
      });
      save.start();
      await waitFor(() => expect(sent).toHaveBeenCalledOnce());
      cleanup();
      release();
      await waitFor(() =>
        expect(toasts[kind]).toHaveBeenCalledExactlyOnceWith(words)
      );
      expect(router.refresh).toHaveBeenCalledTimes(refreshes);
    }
  );
});

describe("A superuser without two-step sign-in", () => {
  const refused = (detail: string) => () =>
    HttpResponse.json({ detail }, { status: 403 });
  const NONE_YET =
    "Set up two-step verification and save recovery codes in account security before using privileged staff tools (mfa_enrolment_required)";
  const NOT_USED =
    "Sign in again with your authenticator or recovery code before using privileged staff tools";

  it("is sent to set it up, in plain words, when granting buildings", async () => {
    server.use(
      http.post(`${BASE}/api/v1/janitorial/grants`, refused(NONE_YET))
    );
    grantControlTower();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("This change was not made.");
    expect(alert).not.toHaveTextContent("mfa_enrolment_required");
    expect(
      screen.getByRole("link", { name: "Open account security" })
    ).toHaveAttribute("href", "https://auth.example.com/security");
    expect(screen.getByRole("link", { name: "Sign in again" })).toHaveAttribute(
      "href",
      "/signin"
    );
    expect(screen.queryByLabelText("Authenticator code")).toBeNull();
    expect(screen.getByLabelText("Barrels Login email")).toHaveValue(
      "sam@gaa.example.com"
    );
  });

  it("is sent to sign in with the code when removing a building", async () => {
    server.use(
      http.post(
        `${BASE}/api/v1/janitorial/grants/:id/revoke`,
        refused(NOT_USED)
      )
    );
    renderManager();
    fireEvent.click(screen.getByRole("button", { name: REMOVE }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This change was not made."
    );
    expect(screen.getByRole("link", { name: "Sign in again" })).toHaveAttribute(
      "href",
      "/signin"
    );
    expect(
      screen.queryByRole("link", { name: "Open account security" })
    ).toBeNull();
  });
});

describe("groupGrants", () => {
  it("groups grants per person", () => {
    const [holder] = groupGrants([
      ...grants,
      { ...grants[0], id: "g2", buildingId: 1 } as (typeof grants)[number],
    ]);
    expect(holder?.name).toBe("Sam Supervisor");
    expect(holder?.grants.map((grant) => grant.buildingId)).toEqual([3, 1]);
  });
});

describe("StaffManager", () => {
  it("stacks a person's details with labels and keeps both edits touch sized", () => {
    renderManager();
    expect(screen.getByRole("table")).toHaveClass("@max-4xl:[&_tbody_tr]:grid");
    const row = screen.getByText("Maria Joseph").closest("tr");
    expect(
      Array.from(
        row?.querySelectorAll("td > span + div") ?? [],
        (value) => value.previousElementSibling?.textContent
      )
    ).toEqual(["Role", "Badge", "Contractor", "Status"]);
    for (const name of ["Edit Maria Joseph", "Edit CleanCo Ltd"]) {
      expect(screen.getByRole("button", { name })).toHaveClass(
        "any-pointer-coarse:size-11"
      );
    }
  });

  it("says that no building is assigned to somebody who sees nobody", () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <StaffManager
          buildings={[]}
          canManageScope={false}
          canManageStaff={false}
          contractors={[]}
          grants={null}
          hasBuilding={false}
          shiftsOnly={false}
          staff={[]}
        />
      </QueryClientProvider>
    );
    expect(screen.getAllByText(NO_BUILDING_AT_ALL)).toHaveLength(2);
    expect(
      screen.queryByText("No contractor registered yet.")
    ).not.toBeInTheDocument();
  });

  it("adds a staff member by Barrels Login email", async () => {
    renderManager();

    fireEvent.click(screen.getByRole("button", { name: "Add staff member" }));
    fireEvent.change(screen.getByLabelText("Barrels Login email"), {
      target: { value: "new@cleanco.example.com" },
    });
    fireEvent.change(screen.getByLabelText("Badge no."), {
      target: { value: "C-020" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(received).toEqual({
        email: "new@cleanco.example.com",
        contractorId: staffList.contractors[0]?.id,
        role: "cleaner",
        badgeNo: "C-020",
      })
    );
  });

  it("shows which organisation each contractor is linked to", () => {
    const [first] = staffList.contractors;
    renderManager([
      { ...first, organisationSlug: "cleanco" },
      { ...first, id: "c2", name: "Other Ltd", organisationSlug: null },
    ] as typeof staffList.contractors);
    expect(screen.getByText("Organisation: cleanco")).toBeInTheDocument();
    expect(
      screen.getByText("No organisation linked (photos need one)")
    ).toBeInTheDocument();
  });

  it("lets a scope manager change the organisation until photos exist", () => {
    const linked = {
      ...staffList.contractors[0],
      organisationId: "org_1",
      organisationSlug: "cleanco",
      organisationLocked: false,
    } as (typeof staffList.contractors)[number];
    renderManager([linked]);

    fireEvent.click(screen.getByRole("button", { name: "Edit CleanCo Ltd" }));

    const field = screen.getByLabelText("Organisation (slug)");
    expect((field as HTMLInputElement).disabled).toBe(false);
    expect(screen.queryByText(LOCK_NOTE, { exact: false })).toBeNull();
  });

  it("locks the organisation and says why once photos exist", () => {
    const locked = {
      ...staffList.contractors[0],
      organisationId: "org_1",
      organisationSlug: "cleanco",
      organisationLocked: true,
    } as (typeof staffList.contractors)[number];
    renderManager([locked]);

    fireEvent.click(screen.getByRole("button", { name: "Edit CleanCo Ltd" }));

    const field = screen.getByLabelText("Organisation (slug)");
    expect((field as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText(LOCK_NOTE, { exact: false })).toBeTruthy();
  });

  it("revokes a building grant", async () => {
    renderManager();

    fireEvent.click(
      screen.getByRole("button", {
        name: "Remove Control Tower from Sam Supervisor",
      })
    );

    await waitFor(() => expect(revoked).toBe(grants[0]?.id));
    expect(router.refresh).toHaveBeenCalled();
  });
});
