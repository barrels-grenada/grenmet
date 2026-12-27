import { configureApiClient } from "@barrelsgd/api-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { toast } from "sonner";
import {
  afterAll,
  afterEach,
  beforeAll,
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

const LOCK_NOTE = "Photos already exist";
const PASSKEY = /passkey/iu;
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
    await codeField();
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
    await codeField();
    fireEvent.click(screen.getByRole("button", { name: "Cancel this change" }));
    expect(screen.queryByLabelText("Authenticator code")).toBeNull();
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

describe("A contractor's organisation when a code is needed", () => {
  /** Rename the contractor and link it in one save; the link is refused at first. */
  function renameAndLink() {
    let links = 0;
    server.use(
      http.put(
        `${BASE}/api/v1/janitorial/contractors/:id/organisation`,
        async ({ request }) => {
          links += 1;
          if (links === 1) return needsCode();
          linked = await request.json();
          return HttpResponse.json({
            ...staffList.contractors[0],
            organisationSlug: "cleanco",
            revision: 3,
          });
        }
      ),
      goodCode
    );
    renderManager();
    fireEvent.click(screen.getByRole("button", { name: "Edit CleanCo Ltd" }));
    fireEvent.change(screen.getByLabelText("Company name"), {
      target: { value: "CleanCo Grenada" },
    });
    fireEvent.change(screen.getByLabelText("Organisation (slug)"), {
      target: { value: "cleanco" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save contractor" }));
  }

  it("saves neither change when the code is cancelled, and keeps both on screen", async () => {
    renameAndLink();
    await codeField();
    fireEvent.click(screen.getByRole("button", { name: "Cancel this change" }));
    expect(screen.getByLabelText("Company name")).toHaveValue(
      "CleanCo Grenada"
    );
    expect(screen.getByLabelText("Organisation (slug)")).toHaveValue("cleanco");
    expect(linked).toBeUndefined();
    expect(renamed).toBeUndefined();
  });

  it("saves both after the code", async () => {
    renameAndLink();
    await giveCode();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(linked).toEqual({
      organisationSlug: "cleanco",
      expectedRevision: staffList.contractors[0]?.revision,
    });
    expect(renamed).toEqual({
      name: "CleanCo Grenada",
      active: true,
      expectedRevision: 3,
    });
  });

  /** Edit the contractor: a name and the organisation "cleanco", then Save. */
  function saveNameAndLink(name: string) {
    renderManager();
    fireEvent.click(screen.getByRole("button", { name: "Edit CleanCo Ltd" }));
    fireEvent.change(screen.getByLabelText("Company name"), {
      target: { value: name },
    });
    fireEvent.change(screen.getByLabelText("Organisation (slug)"), {
      target: { value: "cleanco" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save contractor" }));
  }

  it("sends nothing when the name is blank", async () => {
    saveNameAndLink("   ");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Enter the company name."
    );
    expect(linked).toBeUndefined();
    expect(renamed).toBeUndefined();
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it.each([
    [
      "is already used",
      () => HttpResponse.json({ detail: "Name taken" }, { status: 409 }),
      "The organisation was saved. The company name and Active were not: Name taken",
    ],
    [
      "gets no answer",
      () => HttpResponse.error(),
      "The organisation was saved. It is not known whether the company name and Active were.",
    ],
  ])(
    "says what was saved and loads the page again when the name %s",
    async (_, answer, words) => {
      server.use(
        http.patch(`${BASE}/api/v1/janitorial/contractors/:id`, answer)
      );
      saveNameAndLink("CleanCo Grenada");
      expect(await screen.findByRole("alert")).toHaveTextContent(words);
      expect(linked).toBeDefined();
      expect(router.refresh).toHaveBeenCalledOnce();
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(screen.queryByRole("dialog")).toBeNull();
    }
  );

  it("says so on the page when the dialog was closed before the name was refused", async () => {
    const error = vi.spyOn(toast, "error");
    const started = vi.fn();
    let answer: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    server.use(
      http.patch(`${BASE}/api/v1/janitorial/contractors/:id`, async () => {
        started();
        await held;
        return HttpResponse.json({ detail: "Name taken" }, { status: 409 });
      })
    );
    saveNameAndLink("CleanCo Grenada");
    await waitFor(() => expect(started).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    answer();
    await waitFor(() =>
      expect(error).toHaveBeenCalledExactlyOnceWith(
        "The organisation was saved. The company name and Active were not: Name taken"
      )
    );
    expect(router.refresh).toHaveBeenCalledOnce();
    error.mockRestore();
  });

  it("sends nothing when the company is linked and switched off in one save", async () => {
    renderManager();
    fireEvent.click(screen.getByRole("button", { name: "Edit CleanCo Ltd" }));
    fireEvent.change(screen.getByLabelText("Organisation (slug)"), {
      target: { value: "cleanco" },
    });
    fireEvent.click(screen.getByRole("checkbox", { name: "Active" }));
    fireEvent.click(screen.getByRole("button", { name: "Save contractor" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Nothing was saved."
    );
    expect(linked).toBeUndefined();
    expect(renamed).toBeUndefined();
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("asks to check the link when its answer is lost, and loads the page again", async () => {
    server.use(
      http.put(`${BASE}/api/v1/janitorial/contractors/:id/organisation`, () =>
        HttpResponse.error()
      )
    );
    saveNameAndLink("CleanCo Grenada");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "It is not known whether the organisation was saved."
    );
    expect(renamed).toBeUndefined();
    expect(router.refresh).toHaveBeenCalledOnce();
  });

  it("does not link again when only the name was refused", async () => {
    let links = 0;
    let names = 0;
    server.use(
      http.put(`${BASE}/api/v1/janitorial/contractors/:id/organisation`, () => {
        links += 1;
        return HttpResponse.json({
          ...staffList.contractors[0],
          organisationSlug: "cleanco",
          revision: 3,
        });
      }),
      http.patch(`${BASE}/api/v1/janitorial/contractors/:id`, () => {
        names += 1;
        return names === 1
          ? HttpResponse.json({ detail: "Name taken" }, { status: 409 })
          : HttpResponse.json({ ...staffList.contractors[0], revision: 4 });
      })
    );
    renderManager();
    fireEvent.click(screen.getByRole("button", { name: "Edit CleanCo Ltd" }));
    fireEvent.change(screen.getByLabelText("Organisation (slug)"), {
      target: { value: "cleanco" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save contractor" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Name taken");
    fireEvent.click(screen.getByRole("button", { name: "Save contractor" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(links).toBe(1);
    expect(names).toBe(2);
  });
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

  it("links a contractor to its organisation, then saves the rest on that revision", async () => {
    renderManager();

    fireEvent.click(screen.getByRole("button", { name: "Edit CleanCo Ltd" }));
    fireEvent.change(screen.getByLabelText("Organisation (slug)"), {
      target: { value: "cleanco" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save contractor" }));

    await waitFor(() =>
      expect(renamed).toEqual({
        name: "CleanCo Ltd",
        active: true,
        expectedRevision: 3,
      })
    );
    expect(linked).toEqual({
      organisationSlug: "cleanco",
      expectedRevision: staffList.contractors[0]?.revision,
    });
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
