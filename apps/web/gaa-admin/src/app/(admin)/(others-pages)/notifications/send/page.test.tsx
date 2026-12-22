import type { NoticeTargetsPublic } from "@barrelsgd/api-client";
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
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { sendNotice } from "./actions";
import SendNoticePage from "./page";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth-config", () => ({
  getAuthApiBaseUrl: () => window.location.origin,
  getAuthApiPrefix: () => "/api/v1",
}));
vi.mock("@/lib/passkey-step-up", () => ({
  sessionAccessToken: async () => "test-token",
}));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const ORGANISATIONS = `${window.location.origin}/api/v1/hr/organisations`;
const NOTICES = `${window.location.origin}/api/v1/notifications/notices`;
const OPTIONS = `${NOTICES}/options`;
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

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

async function renderPage(org?: string) {
  render(await SendNoticePage({ searchParams: Promise.resolve({ org }) }));
}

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
  expect(dialog).toHaveTextContent(TITLE);
  expect(dialog).toHaveTextContent(MESSAGE);
  expect(posts).toHaveLength(0);

  fireEvent.click(send);
  expect(send).toBeDisabled();
  fireEvent.click(send);
  expect(
    await screen.findByText("The notice reached 21 people.")
  ).toBeVisible();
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

it("keeps an oversized paste for editing and blocks review", async () => {
  await renderPage();
  const longText = "a".repeat(1001);
  fill("department:ops", longText);
  fireEvent.click(screen.getByRole("button", REVIEW));
  expect(screen.getByRole("alert")).toHaveTextContent("Shorten the message");
  expect(screen.getByLabelText("Message")).toHaveValue(longText);
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

it("keeps the draft when delivery cannot be confirmed", async () => {
  server.use(http.post(NOTICES, () => HttpResponse.error()));
  await renderPage();
  fireEvent.click(review());
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Check with a recipient"
  );
  expect(screen.getByLabelText("Message")).toHaveValue(MESSAGE);
});

it("rejects blank, oversized or combined notices before posting", async () => {
  const post = vi.fn(() => HttpResponse.json({ recipients: 1 }));
  server.use(http.post(NOTICES, post));
  const draft = { title: TITLE, message: MESSAGE, role: "shift_lead" };
  for (const change of [
    { title: " " },
    { title: "a".repeat(121) },
    { message: "a".repeat(1001) },
    { department_id: "ops" },
  ]) {
    const result = await sendNotice("org", { ...draft, ...change });
    expect(result.error).toBeTruthy();
  }
  expect(post).not.toHaveBeenCalled();
});
