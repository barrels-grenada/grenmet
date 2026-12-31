import type { UserPublic } from "@barrelsgd/api-client";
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
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";

const REASON_LABEL = /^Reason/u;
const NOT_VERIFY_EMAIL = /does not verify the email/u;
const READY_TO_SIGN_IN = /Ready to sign in/u;

const actor = vi.hoisted(() => ({ is_superuser: true }));
vi.mock("@barrelsgd/auth", () => ({ useSessionUser: () => actor }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

import { AccountActivation } from "./account-activation";
import { SecurityUrlProvider } from "./security-url";

const user: UserPublic = {
  id: "test-user",
  email: "staff@example.com",
  username: "staff",
  first_name: "Staff",
  last_name: "User",
  full_name: "Staff User",
  created_at: "2026-10-07T00:00:00Z",
  updated_at: "2026-10-07T00:00:00Z",
  is_active: true,
  is_superuser: false,
};
let issued = false;
let calls = 0;
const server = setupServer(
  http.get("http://localhost/api/v1/auth/onboarding/test-user", () =>
    HttpResponse.json({
      user_id: user.id,
      email_verified: false,
      password_setup_pending: true,
      activation_pending: issued,
      can_issue_activation: true,
      apps: [
        {
          app: "cms",
          label: "GMS content",
          available: false,
          blockers: ["password_setup", "cms_grant"],
        },
      ],
    })
  ),
  http.post(
    "http://localhost/api/v1/auth/onboarding/test-user/activation",
    async ({ request }) => {
      expect(await request.json()).toEqual({ identity_confirmed: true });
      issued = true;
      calls++;
      return HttpResponse.json(
        {
          activation_url: "https://auth.example/activate#token=private",
          expires_at: "2026-10-07T23:00:00Z",
        },
        { status: 201 }
      );
    }
  ),
  http.delete(
    "http://localhost/api/v1/auth/onboarding/test-user/activation",
    () => {
      issued = false;
      return new HttpResponse(null, { status: 204 });
    }
  )
);
beforeAll(() => {
  configureApiClient({ baseURL: "http://localhost" });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => {
  cleanup();
  server.resetHandlers();
  actor.is_superuser = true;
  issued = false;
  calls = 0;
});
afterAll(() => server.close());
function mount() {
  return render(
    <SecurityUrlProvider url="https://auth.example/security">
      <Tree />
    </SecurityUrlProvider>
  );
}
function Tree() {
  return (
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: {
            queries: { retry: false },
            mutations: { retry: false },
          },
        })
      }
    >
      <AccountActivation open user={user} />
    </QueryClientProvider>
  );
}
it("requires identity confirmation, displays blockers, and can revoke a private link", async () => {
  mount();
  const button = await screen.findByRole("button", {
    name: "Create activation link",
  });
  expect(button).toBeDisabled();
  expect(
    screen.getByText("Choose Writer or Publisher under CMS access.")
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(button);
  expect(
    await screen.findByLabelText("Copy this private activation link")
  ).toHaveValue("https://auth.example/activate#token=private");
  expect(calls).toBe(1);
  fireEvent.click(
    await screen.findByRole("button", { name: "Revoke activation link" })
  );
  await waitFor(() =>
    expect(
      screen.queryByLabelText("Copy this private activation link")
    ).not.toBeInTheDocument()
  );
});
it("keeps the private link nowhere but on the screen", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const { unmount } = render(
    <SecurityUrlProvider url="https://auth.example/security">
      <QueryClientProvider client={client}>
        <AccountActivation open user={user} />
      </QueryClientProvider>
    </SecurityUrlProvider>
  );
  fireEvent.click(await screen.findByRole("checkbox"));
  fireEvent.click(
    screen.getByRole("button", { name: "Create activation link" })
  );
  await screen.findByDisplayValue(
    "https://auth.example/activate#token=private"
  );
  const kept = () =>
    JSON.stringify(
      client
        .getMutationCache()
        .getAll()
        .map(({ state }) => state)
    );
  await waitFor(() => expect(kept()).not.toContain("token=private"));
  unmount();
  expect(kept()).not.toContain("token=private");
});

it("asks for the authenticator code when issuing a link needs step-up, then issues once (#3424)", async () => {
  let posts = 0;
  server.use(
    http.post(
      "http://localhost/api/v1/auth/onboarding/test-user/activation",
      () => {
        posts += 1;
        if (posts === 1) {
          return HttpResponse.json(
            { detail: "Step-up required", code: "step_up_required" },
            { status: 403 }
          );
        }
        issued = true;
        return HttpResponse.json(
          {
            activation_url: "https://auth.example/activate#token=private",
            expires_at: "2026-10-07T23:00:00Z",
          },
          { status: 201 }
        );
      }
    ),
    http.post("http://localhost/api/v1/auth/sessions/me/step-up", () =>
      HttpResponse.json({ step_up_verified_at: "2026-12-19T10:00:00Z" })
    )
  );
  mount();
  fireEvent.click(await screen.findByRole("checkbox"));
  fireEvent.click(
    await screen.findByRole("button", { name: "Create activation link" })
  );
  fireEvent.change(await screen.findByLabelText("Authenticator code"), {
    target: { value: "123456" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
  expect(
    await screen.findByLabelText("Copy this private activation link")
  ).toHaveValue("https://auth.example/activate#token=private");
  expect(posts).toBe(2);
});

it("locks the activation panels while a code is asked for, and unlocks them on cancel", async () => {
  const refused = () =>
    HttpResponse.json(
      { detail: "Step-up required", code: "step_up_required" },
      { status: 403 }
    );
  server.use(
    http.post(
      "http://localhost/api/v1/auth/onboarding/test-user/activation",
      refused
    ),
    http.post(
      "http://localhost/api/v1/auth/onboarding/test-user/admin-activate",
      refused
    )
  );
  mount();
  fireEvent.click(await screen.findByRole("checkbox"));
  fireEvent.click(
    screen.getByRole("button", { name: "Create activation link" })
  );
  expect(await screen.findByLabelText("Authenticator code")).toHaveFocus();
  expect(screen.getByRole("checkbox")).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Cancel this change" }));
  expect(screen.getByRole("checkbox")).toBeEnabled();
  expect(screen.getByRole("region", { name: "Account setup" })).toHaveFocus();

  fireEvent.click(screen.getByRole("button", { name: "Activate account" }));
  fireEvent.change(screen.getByLabelText(REASON_LABEL), {
    target: { value: "Verified in person at the front desk" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Confirm activation" }));
  expect(await screen.findByLabelText("Authenticator code")).toHaveFocus();
  expect(screen.getByLabelText(REASON_LABEL)).toBeDisabled();
  expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Cancel this change" }));
  expect(screen.getByTestId("admin-account-actions")).toHaveFocus();
  expect(screen.getByLabelText(REASON_LABEL)).toBeEnabled();
  expect(screen.getByLabelText(REASON_LABEL)).toHaveValue(
    "Verified in person at the front desk"
  );
  expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
});

it.each([
  ["an activation link", "at once"],
  ["an activation link", "after the code"],
  ["an activation by hand", "at once"],
  ["an activation by hand", "after the code"],
])(
  "says so when %s is refused %s, and the dialog was closed",
  async (what, when) => {
    const said = vi.spyOn(toast, "info");
    said.mockClear();
    let answer: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const asked = vi.fn();
    const last = when === "at once" ? 1 : 2;
    async function refuse() {
      asked();
      if (asked.mock.calls.length === last) await held;
      return HttpResponse.json(
        { detail: "Step-up required", code: "step_up_required" },
        { status: 403 }
      );
    }
    const base = "http://localhost/api/v1/auth";
    server.use(
      http.post(`${base}/onboarding/test-user/activation`, refuse),
      http.post(`${base}/onboarding/test-user/admin-activate`, refuse),
      http.post(`${base}/sessions/me/step-up`, () =>
        HttpResponse.json({ step_up_verified_at: "2026-12-23T10:00:00Z" })
      )
    );
    const { unmount } = mount();
    if (what === "an activation link") {
      fireEvent.click(await screen.findByRole("checkbox"));
      fireEvent.click(
        screen.getByRole("button", { name: "Create activation link" })
      );
    } else {
      fireEvent.click(
        await screen.findByRole("button", { name: "Activate account" })
      );
      fireEvent.change(screen.getByLabelText(REASON_LABEL), {
        target: { value: "Verified in person at the front desk" },
      });
      fireEvent.click(
        screen.getByRole("button", { name: "Confirm activation" })
      );
    }
    if (last === 2) {
      fireEvent.change(await screen.findByLabelText("Authenticator code"), {
        target: { value: "123456" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
    }
    await waitFor(() => expect(asked).toHaveBeenCalledTimes(last));
    unmount();
    answer();
    await waitFor(() =>
      expect(said).toHaveBeenCalledExactlyOnceWith(
        "A change for staff@example.com was not made: it needs a fresh two-step check. Open the person again to make it."
      )
    );
  }
);

it.each([
  [
    "Revoke activation link",
    "staff@example.com: Unable to revoke the link. Try again.",
  ],
  [
    "Replace activation link",
    "staff@example.com: Unable to issue a link. Refresh the account and try again.",
  ],
  ["Confirm activation", "staff@example.com: Something went wrong. Try again."],
])(
  "says in a toast that %s failed when the dialog was closed before the answer",
  async (action, words) => {
    const said = vi.spyOn(toast, "error");
    said.mockClear();
    issued = true;
    let answer: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const asked = vi.fn();
    async function fail() {
      asked();
      await held;
      return new HttpResponse(null, { status: 503 });
    }
    const base = "http://localhost/api/v1/auth/onboarding/test-user";
    server.use(
      http.post(`${base}/activation`, fail),
      http.delete(`${base}/activation`, fail),
      http.post(`${base}/admin-activate`, fail)
    );
    const { unmount } = mount();
    fireEvent.click(await screen.findByRole("checkbox"));
    if (action === "Confirm activation") {
      fireEvent.click(screen.getByRole("button", { name: "Activate account" }));
      fireEvent.change(screen.getByLabelText(REASON_LABEL), {
        target: { value: "Verified in person at the front desk" },
      });
    }
    fireEvent.click(screen.getByRole("button", { name: action }));
    await waitFor(() => expect(asked).toHaveBeenCalledOnce());
    unmount();
    answer();
    await waitFor(() => expect(said).toHaveBeenCalledExactlyOnceWith(words));
  }
);

it("says that a link was made, but not which, when the dialog was closed before the answer", async () => {
  const said = vi.spyOn(toast, "info");
  said.mockClear();
  let answer: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const asked = vi.fn();
  server.use(
    http.post(
      "http://localhost/api/v1/auth/onboarding/test-user/activation",
      async () => {
        asked();
        await held;
        return HttpResponse.json({
          activation_url: "https://auth.example.com/activate#token=private",
          expires_at: "2026-10-10T00:00:00Z",
        });
      }
    )
  );
  const { unmount } = mount();
  fireEvent.click(await screen.findByRole("checkbox"));
  fireEvent.click(
    screen.getByRole("button", { name: "Create activation link" })
  );
  await waitFor(() => expect(asked).toHaveBeenCalledOnce());
  unmount();
  answer();
  await waitFor(() =>
    expect(said).toHaveBeenCalledExactlyOnceWith(
      "A link was made for staff@example.com, but it is not shown any more. Make a new one when you need it."
    )
  );
});

it.each([
  [
    "a mail that could not be sent",
    false,
    "error",
    "staff@example.com: The mail could not be sent. Check the mail settings, then try again.",
  ],
  [
    "a mail that was sent",
    true,
    "success",
    "staff@example.com: Verification email sent to staff@example.com.",
  ],
] as const)(
  "tells in a toast about %s when the dialog was closed before the answer",
  async (_, delivered, kind, words) => {
    const said = vi.spyOn(toast, kind);
    said.mockClear();
    let answer: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const asked = vi.fn();
    server.use(
      http.post(
        "http://localhost/api/v1/auth/onboarding/test-user/resend-verification",
        async () => {
          asked();
          await held;
          return HttpResponse.json({ delivered, message: "" });
        }
      )
    );
    const { unmount } = mount();
    fireEvent.click(
      await screen.findByRole("button", { name: "Resend verification email" })
    );
    fireEvent.change(screen.getByLabelText(REASON_LABEL), {
      target: { value: "Asked for it at the front desk" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Send verification email" })
    );
    await waitFor(() => expect(asked).toHaveBeenCalledOnce());
    unmount();
    answer();
    await waitFor(() => expect(said).toHaveBeenCalledExactlyOnceWith(words));
  }
);

it("hides identity approval from ordinary staff", () => {
  actor.is_superuser = false;
  mount();
  expect(
    screen.queryByRole("region", { name: "Account setup" })
  ).not.toBeInTheDocument();
});

it("explains MFA setup separately from verification at sign-in", async () => {
  server.use(
    http.get("http://localhost/api/v1/auth/onboarding/test-user", () =>
      HttpResponse.json({
        user_id: user.id,
        email_verified: true,
        password_setup_pending: false,
        activation_pending: false,
        can_issue_activation: false,
        apps: [
          {
            app: "gaa-admin",
            label: "GMS Admin",
            available: false,
            blockers: ["mfa_enrolment"],
            requires_mfa_sign_in: true,
          },
        ],
      })
    )
  );
  mount();
  expect(
    await screen.findByText(
      "Ask the person to set up two-step verification and save recovery codes in account security."
    )
  ).toBeInTheDocument();
  expect(
    screen.getByText(
      "The person must verify their authenticator or a recovery code when signing in."
    )
  ).toBeInTheDocument();
  expect(screen.queryByText(READY_TO_SIGN_IN)).not.toBeInTheDocument();
});

const REASON = "Verified in person at the front desk";
const ACTIVATE_URL =
  "http://localhost/api/v1/auth/onboarding/test-user/admin-activate";

async function fillReason() {
  fireEvent.change(await screen.findByLabelText(REASON_LABEL), {
    target: { value: REASON },
  });
}

async function openActivate() {
  mount();
  fireEvent.click(
    await screen.findByRole("button", { name: "Activate account" })
  );
  await fillReason();
}

it("activates an account with the exact email shown and a reason", async () => {
  let body: unknown;
  server.use(
    http.post(ACTIVATE_URL, async ({ request }) => {
      body = await request.json();
      return HttpResponse.json({
        user_id: user.id,
        email_verified: false,
        password_setup_pending: false,
        activation_pending: false,
        can_issue_activation: false,
        admin_activated: true,
        apps: [],
      });
    })
  );
  mount();
  fireEvent.click(
    await screen.findByRole("button", { name: "Activate account" })
  );
  expect(screen.getByText(NOT_VERIFY_EMAIL)).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Confirm activation" })
  ).toBeDisabled();
  await fillReason();
  fireEvent.click(screen.getByRole("button", { name: "Confirm activation" }));
  expect(await screen.findByRole("status")).toHaveTextContent(
    "Account is activated"
  );
  expect(body).toEqual({ reason: REASON, expected_email: user.email });
});

it("tells the superuser to enrol two-step verification on a 403", async () => {
  server.use(
    http.post(ACTIVATE_URL, () =>
      HttpResponse.json(
        { detail: "superuser_mfa_required: set up two-step verification" },
        { status: 403 }
      )
    )
  );
  await openActivate();
  fireEvent.click(screen.getByRole("button", { name: "Confirm activation" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Set up two-step verification"
  );
  expect(
    screen.getByRole("link", { name: "Open Security settings" })
  ).toHaveAttribute("href", "https://auth.example/security");
});

it("shows the API reason for a 409 and a wait message for 429", async () => {
  server.use(
    http.post(ACTIVATE_URL, () =>
      HttpResponse.json(
        { detail: "The account's email address is not the one you confirmed" },
        { status: 409 }
      )
    )
  );
  await openActivate();
  fireEvent.click(screen.getByRole("button", { name: "Confirm activation" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "not the one you confirmed"
  );
  server.use(
    http.post(ACTIVATE_URL, () =>
      HttpResponse.json({ detail: "slow down" }, { status: 429 })
    )
  );
  fireEvent.click(screen.getByRole("button", { name: "Confirm activation" }));
  await waitFor(() =>
    expect(screen.getByRole("alert")).toHaveTextContent("Too many attempts")
  );
});

it.each([
  ["failed", "The mail could not be sent"],
  [
    "Held: test environment. The link was not sent: this address is not on the list of testers.",
    "Held: test environment. The link was not sent",
  ],
])(
  "says why the verification email did not go out: %s",
  async (message, words) => {
    server.use(
      http.post(
        "http://localhost/api/v1/auth/onboarding/test-user/resend-verification",
        () => HttpResponse.json({ delivered: false, message })
      )
    );
    mount();
    fireEvent.click(
      await screen.findByRole("button", { name: "Resend verification email" })
    );
    await fillReason();
    fireEvent.click(
      screen.getByRole("button", { name: "Send verification email" })
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(words);
  }
);

it("describes an already-activated account neutrally from the returned status", async () => {
  const activated = {
    user_id: user.id,
    email_verified: false,
    password_setup_pending: false,
    activation_pending: false,
    can_issue_activation: false,
    admin_activated: true,
    apps: [],
  };
  server.use(
    http.get("http://localhost/api/v1/auth/onboarding/test-user", () =>
      HttpResponse.json(activated)
    ),
    http.post(ACTIVATE_URL, () => HttpResponse.json(activated))
  );
  await openActivate();
  fireEvent.click(screen.getByRole("button", { name: "Confirm activation" }));
  expect(await screen.findByRole("status")).toHaveTextContent(
    "If it already was, nothing changed"
  );
});

it("focuses the reason, explains the minimum and returns focus on cancel", async () => {
  mount();
  const trigger = await screen.findByRole("button", {
    name: "Activate account",
  });
  fireEvent.click(trigger);
  const reason = await screen.findByLabelText(REASON_LABEL);
  expect(reason).toHaveFocus();
  expect(reason).toHaveAccessibleDescription(
    "The confirm button stays disabled until the reason has at least 10 characters (0 so far)."
  );
  fireEvent.change(reason, { target: { value: "short" } });
  expect(reason).toHaveAttribute("aria-invalid", "true");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Activate account" })
    ).toHaveFocus()
  );
});

it("does not offer activation for a superuser account", async () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AccountActivation open user={{ ...user, is_superuser: true }} />
    </QueryClientProvider>
  );
  expect(
    await screen.findByText("Superuser accounts cannot be activated here.")
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Activate account" })
  ).not.toBeInTheDocument();
});

it("sends a person who waits for staff approval to Add staff, which also finds somebody who registered themselves", async () => {
  server.use(
    http.get("http://localhost/api/v1/auth/onboarding/test-user", () =>
      HttpResponse.json({
        user_id: user.id,
        email_verified: true,
        password_setup_pending: false,
        activation_pending: false,
        can_issue_activation: false,
        apps: [
          {
            app: "gaa-admin",
            label: "GMS Admin",
            available: false,
            blockers: ["staff_approval"],
          },
        ],
      })
    )
  );
  mount();
  expect(
    await screen.findByText("GMS Admin: Setup needed")
  ).toBeInTheDocument();
  expect(
    screen.getByText("Staff approval is still required.")
  ).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Open Users" })).toHaveAttribute(
    "href",
    `/users?approve=${user.id}`
  );
});

it("shows no Add staff step when the blocker is not staff approval", async () => {
  mount();
  await screen.findByRole("button", { name: "Create activation link" });
  expect(
    screen.queryByRole("link", { name: "Open Users" })
  ).not.toBeInTheDocument();
});

it("does not offer superuser account actions to ordinary staff", () => {
  actor.is_superuser = false;
  mount();
  expect(
    screen.queryByRole("button", { name: "Activate account" })
  ).not.toBeInTheDocument();
});

it("offers nothing that opens an account which is switched off or deleted by its owner", async () => {
  const blockers = ["inactive", "staff_approval"];
  server.use(
    http.get("http://localhost/api/v1/auth/onboarding/test-user", () =>
      HttpResponse.json({
        user_id: user.id,
        email_verified: true,
        password_setup_pending: false,
        activation_pending: false,
        can_issue_activation: false,
        admin_activated: false,
        apps: [
          {
            app: "gaa-admin",
            label: "GMS Admin",
            available: false,
            requires_mfa_sign_in: false,
            blockers,
          },
        ],
      })
    )
  );
  mount();
  expect(
    await screen.findByText(
      "Account is disabled. Review this before enabling access."
    )
  ).toBeInTheDocument();
  for (const name of ["Activate account", "Resend verification email"]) {
    expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
  }
  expect(
    screen.queryByRole("link", { name: "Open Users" })
  ).not.toBeInTheDocument();
});
