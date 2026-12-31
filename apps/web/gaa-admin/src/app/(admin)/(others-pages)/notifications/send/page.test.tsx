import type { NoticeTargetsPublic } from "@barrelsgd/api-client";
import { configureApiClient } from "@barrelsgd/api-client";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
} from "vitest";
import { AccountChanged } from "@/components/account-changed/account-changed";
import { waitForAccount, waitsForItsAccount } from "@/lib/page-account-client";
import { reportError } from "@/lib/report-error";
import { sendNotice } from "./actions";
import SendNoticePage from "./page";

const ANN = { email: "ann@example.com", full_name: "Ann", id: "account-ann" };
const BEN = { email: "ben@example.com", full_name: "Ben", id: "account-ben" };
const signedIn = vi.hoisted(() => ({ user: {} }));
vi.mock("@barrelsgd/auth", () => ({ useSessionUser: () => ANN }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/auth-config", () => ({
  getAuthApiBaseUrl: () => window.location.origin,
  getAuthApiPrefix: () => "/api/v1",
}));
vi.mock("@/lib/passkey-step-up", () => ({
  sessionAccess: async () => ({
    access_token: "test-token",
    user: await signedIn.user,
  }),
}));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const ORGANISATIONS = `${window.location.origin}/api/v1/hr/organisations`;
const NOTICES = `${window.location.origin}/api/v1/notifications/notices`;
const OPTIONS = `${NOTICES}/options`;
const STEP_UP = `${window.location.origin}/api/v1/auth/sessions/me/step-up`;
const organisation = { id: "org", name: "Airport", code: "A" };
const targets: NoticeTargetsPublic = {
  departments: [
    { id: "ops", name: "Operations", recipients: 23 },
    { id: "empty", name: "Training", recipients: 0 },
  ],
  roles: [{ key: "shift_lead", name: "Shift lead", recipients: 1 }],
};
const server = setupServer(
  http.get(ORGANISATIONS, () => HttpResponse.json([organisation])),
  http.get(OPTIONS, () => HttpResponse.json(targets))
);

beforeEach(() => {
  signedIn.user = ANN;
});
beforeAll(() => {
  configureApiClient({ baseURL: window.location.origin });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

async function renderPage(org?: string) {
  render(await SendNoticePage({ searchParams: Promise.resolve({ org }) }));
}

const BEN_NOW =
  "Not done: Ben is signed in now, and somebody else opened this page.";
const REVIEW = { name: "Review notice" };
const SEND = { name: "Send notice" };
const MESSAGE = "Meet at the gate.";
const TITLE = "Briefing";

function fill(value = "department:ops", message = MESSAGE) {
  fireEvent.change(screen.getByLabelText("Department or role"), {
    target: { value },
  });
  fireEvent.change(screen.getByLabelText("Title"), {
    target: { value: TITLE },
  });
  fireEvent.change(screen.getByLabelText("Message"), {
    target: { value: message },
  });
}

function review(value?: string) {
  fill(value);
  fireEvent.click(screen.getByRole("button", REVIEW));
  return screen.getByRole("button", SEND);
}

it("shows each target with how many people it reaches", async () => {
  await renderPage();
  const choices = within(screen.getByRole("combobox"));
  expect(
    choices.getByText("Department · Operations · 23 people")
  ).toBeEnabled();
  expect(choices.getByText("Department · Training · 0 people")).toBeDisabled();
  expect(choices.getByText("Role · Shift lead · 1 person")).toBeEnabled();
});

it.each(["Title", "Message"])(
  "asks before Back to notifications discards a typed %s",
  async (label) => {
    await renderPage();
    const back = { name: "Back to notifications" };
    expect(screen.getByRole("link", back)).toHaveAttribute(
      "href",
      "/notifications"
    );
    const field = screen.getByLabelText(label);
    fireEvent.change(field, { target: { value: "Draft" } });
    fireEvent.click(screen.getByRole("button", back));
    const dialog = within(screen.getByRole("alertdialog"));
    expect(dialog.getByRole("link", { name: "Discard draft" })).toHaveAttribute(
      "href",
      "/notifications"
    );
    fireEvent.click(dialog.getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(field).toHaveValue("Draft");
  }
);

it("sends a notice and reports the count even on a double click", async () => {
  const posts: unknown[] = [];
  server.use(
    http.post(NOTICES, async ({ request }) => {
      posts.push({
        org: new URL(request.url).searchParams.get("organisation_id"),
        body: await request.json(),
      });
      return HttpResponse.json({ recipients: 21 }, { status: 201 });
    })
  );
  await renderPage();
  const send = review();
  const dialog = screen.getByRole("alertdialog");
  expect(dialog).toHaveTextContent(
    "Airport · Department · Operations · 23 people"
  );
  expect(dialog).toHaveTextContent(
    "This cannot be undone. People may also get it by email."
  );
  expect(dialog).toHaveTextContent(
    "The count can include people with roles set in the notification settings."
  );
  expect(dialog).toHaveTextContent(TITLE);
  expect(dialog).toHaveTextContent(MESSAGE);
  expect(posts).toHaveLength(0);

  fireEvent.click(send);
  expect(send).toBeDisabled();
  fireEvent.click(send);
  const result = await screen.findByText("The notice reached 21 people.");
  expect(result).toBeVisible();
  await waitFor(() => expect(result).toHaveFocus());
  expect(screen.queryByRole("button", REVIEW)).toBeNull();
  expect(posts).toEqual([
    {
      org: "org",
      body: { department_id: "ops", title: TITLE, message: MESSAGE },
    },
  ]);
});

it("allows keyboard cancellation and sends the selected role key", async () => {
  const user = userEvent.setup();
  const posts: unknown[] = [];
  server.use(
    http.post(NOTICES, async ({ request }) => {
      posts.push(await request.json());
      return HttpResponse.json({ recipients: 1 }, { status: 201 });
    })
  );
  await renderPage();
  review("role:shift_lead");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(posts).toHaveLength(0);
  expect(screen.getByLabelText("Message")).toHaveValue(MESSAGE);
  await user.click(screen.getByRole("button", REVIEW));
  await user.click(screen.getByRole("button", SEND));
  expect(await screen.findByText("The notice reached 1 person.")).toBeVisible();
  expect(posts).toEqual([
    { role: "shift_lead", title: TITLE, message: MESSAGE },
  ]);
});

it.each([
  { header: "45", hint: "Try again in 45 seconds." },
  { header: "60", hint: "Try again in 1 minute." },
  { header: "61", hint: "Try again in 2 minutes." },
  { header: null, hint: "Try again later." },
  { header: "invalid", hint: "Try again later." },
])("shows when to try again after a 429 ($header)", async (testCase) => {
  const { header, hint } = testCase;
  server.use(
    http.post(NOTICES, () =>
      HttpResponse.json(
        { detail: "Limited" },
        { status: 429, headers: header ? { "Retry-After": header } : {} }
      )
    )
  );
  await renderPage();
  fireEvent.click(review());
  expect(await screen.findByRole("alert")).toHaveTextContent(hint);
  expect(screen.getByLabelText("Message")).toHaveValue(MESSAGE);
});

async function verifyAndRetry(
  outcome: "sent" | "refused",
  held?: Promise<void>
) {
  const requests: unknown[] = [];
  server.use(
    http.post(NOTICES, async ({ request }) => {
      requests.push(await request.json());
      if (requests.length === 1 || outcome === "refused") {
        return HttpResponse.json(
          { detail: "Step-up required", code: "step_up_required" },
          { status: 403 }
        );
      }
      await held;
      return HttpResponse.json({ recipients: 23 }, { status: 201 });
    }),
    http.post(STEP_UP, async ({ request }) => {
      requests.push(await request.json());
      return HttpResponse.json({ step_up_verified_at: "2026-12-21T10:00:00Z" });
    })
  );
  await renderPage();
  fireEvent.click(review());
  const code = await screen.findByLabelText("Authenticator code");
  await waitFor(() => expect(code).toHaveFocus());
  expect(screen.getByLabelText("Message")).toBeDisabled();
  expect(requests).toHaveLength(1);
  fireEvent.change(code, { target: { value: "123456" } });
  fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
  return requests;
}

it("disables Back while retrying the notice after verification", async () => {
  let answer: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const requests = await verifyAndRetry("sent", held);
  const back = { name: "Back to notifications" };
  try {
    await screen.findByRole("button", { name: "Sending…" });
    expect(screen.getByRole("button", back)).toBeDisabled();
  } finally {
    answer();
  }
  expect(
    await screen.findByText("The notice reached 23 people.")
  ).toBeVisible();
  expect(screen.getByRole("link", back)).toHaveAttribute(
    "href",
    "/notifications"
  );
  const draft = { department_id: "ops", title: TITLE, message: MESSAGE };
  expect(requests).toEqual([draft, { code: "123456" }, draft]);
});

it("stops after a second step-up refusal and keeps the draft", async () => {
  const requests = await verifyAndRetry("refused");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "still refused after the code"
  );
  expect(screen.queryByLabelText("Authenticator code")).toBeNull();
  expect(screen.getByLabelText("Message")).toHaveValue(MESSAGE);
  expect(requests).toHaveLength(3);
});

const NO_PERMISSION = "You do not have permission to send notices";

it("shows the API refusal without the key on a direct visit", async () => {
  server.use(
    http.get(OPTIONS, () =>
      HttpResponse.json({ detail: "Insufficient scope" }, { status: 403 })
    )
  );
  await renderPage();
  expect(screen.getByRole("alert")).toHaveTextContent(NO_PERMISSION);
  expect(screen.queryByRole("button", REVIEW)).toBeNull();
});

it("shows the API refusal if permission changed before sending", async () => {
  server.use(
    http.post(NOTICES, () =>
      HttpResponse.json({ detail: "Insufficient scope" }, { status: 403 })
    )
  );
  await renderPage();
  fireEvent.click(review());
  expect(await screen.findByRole("alert")).toHaveTextContent(NO_PERMISSION);
});

it("does not offer to send when nobody can receive a notice", async () => {
  server.use(
    http.get(OPTIONS, () => HttpResponse.json({ departments: [], roles: [] }))
  );
  await renderPage();
  expect(screen.getByRole("status")).toHaveTextContent("Nobody can receive");
  expect(screen.queryByRole("button", REVIEW)).toBeNull();
});

it("asks which organisation before reading its groups", async () => {
  const requested: unknown[] = [];
  server.use(
    http.get(ORGANISATIONS, () =>
      HttpResponse.json([organisation, { id: "b", code: "B", name: "Office" }])
    ),
    http.get(OPTIONS, ({ request }) => {
      requested.push(new URL(request.url).searchParams.get("organisation_id"));
      return HttpResponse.json(targets);
    })
  );
  await renderPage();
  expect(requested).toEqual([]);
  expect(screen.getByRole("link", { name: "Office" })).toHaveAttribute(
    "href",
    "/notifications/send?org=b"
  );
  await renderPage("b");
  expect(requested).toEqual(["b"]);
});

it("counts down and sends all 792 message characters", async () => {
  const message = "a".repeat(791);
  const posts: unknown[] = [];
  server.use(
    http.post(NOTICES, async ({ request }) => {
      posts.push(await request.json());
      return HttpResponse.json({ recipients: 1 }, { status: 201 });
    })
  );
  await renderPage();
  fill("department:ops", message);
  const field = screen.getByLabelText("Message");
  expect(field).toHaveAccessibleDescription("1 character left");
  fireEvent.change(field, { target: { value: `${message}!` } });
  expect(field).toHaveAccessibleDescription("0 characters left");
  fireEvent.click(screen.getByRole("button", REVIEW));
  fireEvent.click(screen.getByRole("button", SEND));
  expect(await screen.findByText("The notice reached 1 person.")).toBeVisible();
  expect(posts).toEqual([
    { department_id: "ops", title: TITLE, message: `${message}!` },
  ]);
});

it("keeps an oversized paste for editing and blocks review", async () => {
  await renderPage();
  const longText = "a".repeat(793);
  fill("department:ops", longText);
  fireEvent.click(screen.getByRole("button", REVIEW));
  expect(screen.getByRole("alert")).toHaveTextContent("Shorten the message");
  expect(screen.getByLabelText("Message")).toHaveValue(longText);
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

const NOTICE_REDIRECT = new URL("/notice-redirect-fixture", OPTIONS).href;

function expectSafeReport(operation: "load" | "send") {
  expect(reportError).toHaveBeenCalledTimes(1);
  expect(reportError).toHaveBeenCalledWith(
    new Error(`Notice ${operation} failed`),
    "notifications"
  );
  const error = vi.mocked(reportError).mock.calls[0]?.[0];
  expect(error).not.toHaveProperty("cause");
  expect(error).not.toHaveProperty("request");
}

it("does not follow a redirect while loading notice recipients", async () => {
  vi.mocked(reportError).mockClear();
  const redirected = vi.fn(() => HttpResponse.json(targets));
  const read = vi.fn((_context: { request: Request }) =>
    HttpResponse.json(targets, {
      status: 307,
      headers: { Location: NOTICE_REDIRECT },
    })
  );
  server.use(http.get(OPTIONS, read), http.get(NOTICE_REDIRECT, redirected));

  await renderPage();

  expect(screen.getByRole("alert")).toHaveTextContent(
    "Could not load the list of recipients."
  );
  expect(screen.queryByRole("button", REVIEW)).toBeNull();
  expect(read).toHaveBeenCalledTimes(1);
  const readRequest = read.mock.calls[0]?.[0].request;
  expect(readRequest?.redirect).toBe("manual");
  expect(readRequest?.headers.get("Authorization")).toBe("Bearer test-token");
  expect(redirected).not.toHaveBeenCalled();
  expectSafeReport("load");
});

it("keeps a notice draft and does not follow or retry a send redirect", async () => {
  vi.mocked(reportError).mockClear();
  const redirected = vi.fn(() => HttpResponse.json({ recipients: 1 }));
  const send = vi.fn((_context: { request: Request }) =>
    HttpResponse.json(
      { recipients: 1 },
      { status: 307, headers: { Location: NOTICE_REDIRECT } }
    )
  );
  server.use(http.post(NOTICES, send), http.post(NOTICE_REDIRECT, redirected));

  await renderPage();
  fireEvent.click(review());

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Check with a recipient before sending again."
  );
  expect(screen.getByLabelText("Message")).toHaveValue(MESSAGE);
  expect(screen.queryByLabelText("Authenticator code")).toBeNull();
  expect(send).toHaveBeenCalledTimes(1);
  const sendRequest = send.mock.calls[0]?.[0].request;
  expect(sendRequest?.redirect).toBe("manual");
  expect(sendRequest?.headers.get("Authorization")).toBe("Bearer test-token");
  expect(redirected).not.toHaveBeenCalled();
  expectSafeReport("send");
});

it.each([408, 503, "network"])(
  "keeps the draft and repeats the delivery warning on review after %s",
  async (failure) => {
    server.use(
      http.post(NOTICES, () =>
        typeof failure === "number"
          ? new HttpResponse(null, { status: failure })
          : HttpResponse.error()
      )
    );
    await renderPage();
    fireEvent.click(review());
    const warning = "Check with a recipient before sending again.";
    expect(await screen.findByRole("alert")).toHaveTextContent(warning);
    expect(screen.getByLabelText("Message")).toHaveValue(MESSAGE);
    fireEvent.click(screen.getByRole("button", REVIEW));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent(warning);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(warning);
  }
);

it("announces a fresh warning after a second unconfirmed send", async () => {
  server.use(http.post(NOTICES, () => new HttpResponse(null, { status: 503 })));
  await renderPage();
  fireEvent.click(review());
  const first = await screen.findByRole("alert");
  expect(first).toHaveTextContent("Delivery could not be confirmed.");

  fireEvent.click(screen.getByRole("button", REVIEW));
  fireEvent.click(screen.getByRole("button", SEND));
  await screen.findByRole("button", REVIEW);
  const second = screen.getByRole("alert");
  expect(second).not.toBe(first);
  expect(second).toHaveTextContent(
    "Once again, we could not confirm delivery."
  );
  expect(second).toHaveTextContent(
    "Check with a recipient before sending again."
  );
  // The way back is locked only while a send runs.
  fireEvent.click(
    screen.getByRole("button", { name: "Back to notifications" })
  );
  expect(screen.getByRole("link", { name: "Discard draft" })).toHaveAttribute(
    "href",
    "/notifications"
  );
});

it("sends nothing when another person is signed in by then, and keeps the text", async () => {
  const post = vi.fn(() => HttpResponse.json({ recipients: 1 }));
  server.use(http.post(NOTICES, post));
  await renderPage();
  const { rerender } = render(<AccountChanged />);
  const send = review();
  signedIn.user = BEN;
  fireEvent.click(send);
  expect(await screen.findByText(BEN_NOW)).toBeVisible();
  rerender(<AccountChanged />);
  expect(screen.getByText("Not done: Ben is signed in now")).toBeVisible();
  expect(screen.getByLabelText("Message")).toHaveValue(MESSAGE);
  expect(post).not.toHaveBeenCalled();
});

it("makes the page of a refused notice wait, not the one that is open by then", async () => {
  const start = window.location.pathname;
  const access = Promise.withResolvers<typeof BEN>();
  await renderPage();
  signedIn.user = access.promise;
  fireEvent.click(review());
  window.history.pushState(null, "", "/hr");
  access.resolve(BEN);
  expect(await screen.findByText(BEN_NOW)).toBeVisible();
  expect(waitsForItsAccount()).toBe(false);
  window.history.pushState(null, "", start);
  expect(waitsForItsAccount()).toBe(true);
  waitForAccount(false);
});

it("does not end a wait that began after the notice went out", async () => {
  const start = window.location.pathname;
  const answer = Promise.withResolvers<Response>();
  server.use(http.post(NOTICES, () => answer.promise));
  await renderPage();
  fireEvent.click(review());
  window.history.pushState(null, "", "/hr");
  waitForAccount(true);
  answer.resolve(HttpResponse.json({ recipients: 1 }, { status: 201 }));
  expect(await screen.findByText("The notice reached 1 person.")).toBeVisible();
  expect(waitsForItsAccount()).toBe(true);
  window.history.pushState(null, "", start);
  waitForAccount(false);
});

it("asks for a reload when the page does not name its account", async () => {
  const post = vi.fn(() => HttpResponse.json({ recipients: 1 }));
  server.use(http.post(NOTICES, post));
  const draft = { title: TITLE, message: MESSAGE, role: "shift_lead" };
  const result = await sendNotice("org", draft, undefined as never);
  expect(result.error).toContain("out of date");
  expect(post).not.toHaveBeenCalled();
});

it("rejects blank, oversized or combined notices before posting", async () => {
  const post = vi.fn(() => HttpResponse.json({ recipients: 1 }));
  server.use(http.post(NOTICES, post));
  const draft = { title: TITLE, message: MESSAGE, role: "shift_lead" };
  for (const change of [
    { title: " " },
    { title: "a".repeat(121) },
    { message: "a".repeat(793) },
    { department_id: "ops" },
  ]) {
    const result = await sendNotice("org", { ...draft, ...change }, ANN.id);
    expect(result.error).toBeTruthy();
  }
  expect(post).not.toHaveBeenCalled();
});
