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

import { SignInSetup } from "./sign-in-setup";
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

const user: UserPublic = {
  id: "target-user",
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

const OPEN_LINK_STEP =
  /scan a code with their own\s+phone and choose their own password/iu;
const NEVER_SEE_PASSWORD = /you never see it/iu;
const IN_PERSON = /Only do this in person/u;
const SCAN_LABEL = /Code that opens the set-up page/u;
const OUTSIDE_SCOPE = /outside your management scope/iu;
const COPY_FAILED_TEXT = /Copying did not work in this browser/u;
const REASON_LABEL = /Reason/u;
const TWO_STEP_TEXT = /two-step verification/iu;
const TEN_CHARACTER_HINT =
  /at least 10 characters when the email is verified/iu;
const LINK = "https://auth.example/activate#token=private-link-token";
const SETUP_URL =
  "http://localhost/api/v1/auth/onboarding/target-user/sign-in-setup";
const REVOKE_URL = SETUP_URL;

let issueStatus = 201;
let issueDetail = "";
let issueCalls = 0;
let revoked = false;
const server = setupServer(
  http.post(SETUP_URL, async ({ request }) => {
    issueCalls++;
    expect(await request.json()).toEqual({
      identity_confirmed: true,
      reason: "Work mailbox not live yet",
    });
    if (issueStatus !== 201) {
      return HttpResponse.json(
        { detail: issueDetail },
        { status: issueStatus }
      );
    }
    return HttpResponse.json(
      { activation_url: LINK, expires_at: "2026-10-10T00:00:00Z" },
      { status: 201 }
    );
  }),
  http.delete(REVOKE_URL, () => {
    revoked = true;
    return new HttpResponse(null, { status: 204 });
  })
);

beforeAll(() => {
  configureApiClient({ baseURL: "http://localhost" });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => {
  cleanup();
  server.resetHandlers();
  issueStatus = 201;
  issueDetail = "";
  issueCalls = 0;
  revoked = false;
  vi.restoreAllMocks();
});
afterAll(() => server.close());

function renderPanel() {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <SignInSetup open user={user} />
    </QueryClientProvider>
  );
}

function fillReason() {
  fireEvent.change(screen.getByLabelText(REASON_LABEL), {
    target: { value: "Work mailbox not live yet" },
  });
}

function openPanel() {
  fireEvent.click(
    screen.getByRole("button", { name: "Help this person sign in" })
  );
}

it("explains the step in plain language and keeps create disabled until identity and reason are given", () => {
  renderPanel();
  openPanel();
  expect(screen.getByText(OPEN_LINK_STEP)).toBeTruthy();
  expect(screen.getByText(NEVER_SEE_PASSWORD)).toBeTruthy();
  expect(screen.getByText(IN_PERSON)).toBeTruthy();
  expect(
    screen.getByLabelText("Staff is here, and I know who they are")
  ).toBeTruthy();
  const create = screen.getByRole("button", { name: "Show the code to scan" });
  expect((create as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("checkbox"));
  expect((create as HTMLButtonElement).disabled).toBe(true);
  fillReason();
  expect((create as HTMLButtonElement).disabled).toBe(false);
});

it("shows the link once and copies it on request", async () => {
  const writeText = vi.fn(async () => undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  renderPanel();
  openPanel();
  fireEvent.click(screen.getByRole("checkbox"));
  fillReason();
  fireEvent.click(
    screen.getByRole("button", { name: "Show the code to scan" })
  );
  const field = await screen.findByDisplayValue(LINK);
  expect((field as HTMLInputElement).readOnly).toBe(true);
  expect(screen.getByRole("img", { name: SCAN_LABEL })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(LINK));
  expect(issueCalls).toBe(1);
});

it("explains a failed clipboard write in plain words", async () => {
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: vi.fn(() => Promise.reject(new Error("denied"))) },
  });
  renderPanel();
  openPanel();
  fireEvent.click(screen.getByRole("checkbox"));
  fillReason();
  fireEvent.click(
    screen.getByRole("button", { name: "Show the code to scan" })
  );
  await screen.findByDisplayValue(LINK);
  fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
  expect(await screen.findByText(COPY_FAILED_TEXT)).toBeTruthy();
});

it("explains a scope refusal without naming the account", async () => {
  issueStatus = 404;
  issueDetail = "Account not found";
  renderPanel();
  openPanel();
  fireEvent.click(screen.getByRole("checkbox"));
  fillReason();
  fireEvent.click(
    screen.getByRole("button", { name: "Show the code to scan" })
  );
  expect(await screen.findByText(OUTSIDE_SCOPE)).toBeTruthy();
  expect(screen.queryByDisplayValue(LINK)).toBeNull();
});

it("asks for two-step verification when the caller has no authenticator", async () => {
  issueStatus = 403;
  issueDetail =
    "Set up two-step verification and save recovery codes in account security before using privileged staff tools (mfa_enrolment_required)";
  renderPanel();
  openPanel();
  fireEvent.click(screen.getByRole("checkbox"));
  fillReason();
  fireEvent.click(
    screen.getByRole("button", { name: "Show the code to scan" })
  );
  expect(await screen.findByText(TWO_STEP_TEXT)).toBeTruthy();
});

it("maps a 409 to the server reason and says nothing changed", async () => {
  issueStatus = 409;
  issueDetail = "Employment has ended, so sign-in setup is not available";
  renderPanel();
  openPanel();
  fireEvent.click(screen.getByRole("checkbox"));
  fillReason();
  fireEvent.click(
    screen.getByRole("button", { name: "Show the code to scan" })
  );
  expect(
    await screen.findByText(
      "Employment has ended, so sign-in setup is not available. Nothing was changed."
    )
  ).toBeTruthy();
});

it("states the 10-character reason rule and shows the server's 422 reason", async () => {
  issueStatus = 422;
  issueDetail =
    "Give a reason of at least 10 characters: this person's email is verified, so sign-in setup needs one";
  renderPanel();
  openPanel();
  expect(screen.getByText(TEN_CHARACTER_HINT)).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox"));
  fillReason();
  fireEvent.click(
    screen.getByRole("button", { name: "Show the code to scan" })
  );
  expect(
    await screen.findByText(
      "Give a reason of at least 10 characters: this person's email is verified, so sign-in setup needs one. Nothing was changed."
    )
  ).toBeTruthy();
});

it("revokes an issued link", async () => {
  renderPanel();
  openPanel();
  fireEvent.click(screen.getByRole("checkbox"));
  fillReason();
  fireEvent.click(
    screen.getByRole("button", { name: "Show the code to scan" })
  );
  await screen.findByDisplayValue(LINK);
  fireEvent.click(screen.getByRole("button", { name: "Cancel this code" }));
  await waitFor(() => expect(revoked).toBe(true));
  await waitFor(() => expect(screen.queryByDisplayValue(LINK)).toBeNull());
});

/** Refuse the first `refusals` requests until a code is given; returns the count. */
function serveLinkNeedingCode(refusals: number) {
  const calls = { count: 0 };
  server.use(
    http.post(SETUP_URL, () => {
      calls.count++;
      return calls.count <= refusals
        ? HttpResponse.json(
            { detail: "Step-up required", code: "step_up_required" },
            { status: 403 }
          )
        : HttpResponse.json(
            { activation_url: LINK, expires_at: "2026-10-10T00:00:00Z" },
            { status: 201 }
          );
    }),
    http.post("http://localhost/api/v1/auth/sessions/me/step-up", () =>
      HttpResponse.json({ step_up_verified_at: "2026-12-21T10:00:00Z" })
    )
  );
  return calls;
}

/** Fill the panel and press Create; the code prompt opens. */
function createLink() {
  renderPanel();
  openPanel();
  fireEvent.click(screen.getByRole("checkbox"));
  fillReason();
  fireEvent.click(
    screen.getByRole("button", { name: "Show the code to scan" })
  );
  return screen.findByLabelText("Authenticator code");
}

it("asks for the code when the link needs it, then shows the link", async () => {
  const calls = serveLinkNeedingCode(1);
  fireEvent.change(await createLink(), { target: { value: "123456" } });
  fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
  expect(await screen.findByDisplayValue(LINK)).toBeTruthy();
  expect(calls.count).toBe(2);
  expect(screen.queryByLabelText("Authenticator code")).toBeNull();
});

it("keeps the reason and makes no link when the code is cancelled", async () => {
  const calls = serveLinkNeedingCode(1);
  await createLink();
  fireEvent.click(screen.getByRole("button", { name: "Cancel this change" }));
  expect(toast.info).toHaveBeenCalledWith(STEP_UP_CANCELLED_MESSAGE);
  expect(screen.queryByLabelText("Authenticator code")).toBeNull();
  expect(screen.queryByDisplayValue(LINK)).toBeNull();
  expect((screen.getByLabelText(REASON_LABEL) as HTMLInputElement).value).toBe(
    "Work mailbox not live yet"
  );
  expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(true);
  expect(calls.count).toBe(1);
});

it("says so, and stops, when the link is refused again after the code", async () => {
  const calls = serveLinkNeedingCode(2);
  fireEvent.change(await createLink(), { target: { value: "123456" } });
  fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
  expect(await screen.findByText(STEP_UP_AGAIN_MESSAGE)).toBeTruthy();
  expect(calls.count).toBe(2);
});

it("locks the panel while its code is asked for, and unlocks it on cancel", async () => {
  const calls = serveLinkNeedingCode(1);
  expect(await createLink()).toHaveFocus();
  const create = screen.getByRole("button", { name: "Show the code to scan" });
  expect(screen.getByLabelText(REASON_LABEL)).toBeDisabled();
  expect(screen.getByRole("checkbox")).toBeDisabled();
  expect(create).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Cancel this change" }));
  expect(screen.getByLabelText(REASON_LABEL)).toBeEnabled();
  expect(screen.getByRole("checkbox")).toBeEnabled();
  expect(create).toBeEnabled();
  expect(screen.getByRole("region", { name: "Sign-in setup" })).toHaveFocus();
  expect(calls.count).toBe(1);
});

it.each([
  ["Make a new code", "staff@example.com: Something went wrong. Try again."],
  [
    "Cancel this code",
    "staff@example.com: Unable to cancel the code. Try again.",
  ],
])(
  "says in a toast that %s failed when the dialog was closed before the answer",
  async (action, words) => {
    const { unmount } = renderPanel();
    openPanel();
    fireEvent.click(screen.getByRole("checkbox"));
    fillReason();
    fireEvent.click(
      screen.getByRole("button", { name: "Show the code to scan" })
    );
    await screen.findByDisplayValue(LINK);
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
    server.use(http.post(SETUP_URL, fail), http.delete(REVOKE_URL, fail));
    fireEvent.click(await screen.findByRole("button", { name: action }));
    await waitFor(() => expect(asked).toHaveBeenCalledOnce());
    vi.mocked(toast.error).mockClear();
    unmount();
    answer();
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(words)
    );
  }
);

it("says that a link was made, but not which, when the dialog was closed before the answer", async () => {
  let answer: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const asked = vi.fn();
  server.use(
    http.post(SETUP_URL, async () => {
      asked();
      await held;
      return HttpResponse.json(
        { activation_url: LINK, expires_at: "2026-10-10T00:00:00Z" },
        { status: 201 }
      );
    })
  );
  const { unmount } = renderPanel();
  openPanel();
  fireEvent.click(screen.getByRole("checkbox"));
  fillReason();
  fireEvent.click(
    screen.getByRole("button", { name: "Show the code to scan" })
  );
  await waitFor(() => expect(asked).toHaveBeenCalledOnce());
  vi.mocked(toast.info).mockClear();
  unmount();
  answer();
  await waitFor(() =>
    expect(toast.info).toHaveBeenCalledExactlyOnceWith(
      "A link was made for staff@example.com, but it is not shown any more. Make a new one when you need it."
    )
  );
});

it("cannot revoke a link while its replacement waits for a code", async () => {
  let posts = 0;
  server.use(
    http.post(SETUP_URL, () => {
      posts++;
      return posts === 1
        ? HttpResponse.json(
            { activation_url: LINK, expires_at: "2026-10-10T00:00:00Z" },
            { status: 201 }
          )
        : HttpResponse.json(
            { detail: "Step-up required", code: "step_up_required" },
            { status: 403 }
          );
    })
  );
  renderPanel();
  openPanel();
  fireEvent.click(screen.getByRole("checkbox"));
  fillReason();
  fireEvent.click(
    screen.getByRole("button", { name: "Show the code to scan" })
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Make a new code" })
  );
  await screen.findByLabelText("Authenticator code");
  expect(
    screen.getByRole("button", { name: "Cancel this code" })
  ).toBeDisabled();
});
