import { configureApiClient } from "@barrelsgd/api-client";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { ANN, onAnnsPage } from "@/test/on-page";
import { NotificationPreferencesPanel } from "./notification-preferences-panel";

const NOTHING_TO_CHOOSE = /There are no notifications to choose from yet/u;

const { reportError } = vi.hoisted(() => ({ reportError: vi.fn() }));
vi.mock("@/lib/report-error", () => ({ reportError }));

const BASE = "http://localhost";
const PREFERENCES = `${BASE}/api/v1/notifications/preferences`;

const TICKETS = {
  event_key: "events.ticket_issued",
  label: "Tickets issued",
  description: "When tickets you claimed are ready.",
  email_mutable: true,
  email_enabled: true,
  bell_mutable: true,
  bell_enabled: true,
  urgent: false,
};
const URGENT = {
  event_key: "gms.warning",
  label: "Weather warning",
  description: "A warning was issued.",
  email_mutable: true,
  email_enabled: true,
  bell_mutable: false,
  bell_enabled: true,
  urgent: true,
};

const server = setupServer();
let sent: unknown[] = [];
let account: string | null = null;
let reply: (body: unknown) => Response = () =>
  HttpResponse.json([{ ...TICKETS, email_enabled: false }, URGENT]);

beforeAll(() => {
  server.listen({ onUnhandledRequest: "error" });
  configureApiClient({ baseURL: BASE });
});

afterEach(() => {
  cleanup();
  server.resetHandlers();
  sent = [];
  reportError.mockClear();
  reply = () =>
    HttpResponse.json([{ ...TICKETS, email_enabled: false }, URGENT]);
});

afterAll(() => server.close());

function mount(initial = [TICKETS, URGENT]) {
  server.use(
    http.put(PREFERENCES, async ({ request }) => {
      const body = await request.json();
      account = request.headers.get("x-page-account");
      sent.push(body);
      return reply(body);
    })
  );
  return render(
    <NotificationPreferencesPanel initialPreferences={initial} />,
    onAnnsPage
  );
}

describe("NotificationPreferencesPanel", () => {
  it("shows a bell and an email switch per notification", () => {
    mount();
    expect(
      screen.getByRole("switch", { name: "Bell: Tickets issued" })
    ).toBeChecked();
    expect(
      screen.getByRole("switch", { name: "Email: Tickets issued" })
    ).toBeChecked();
    expect(screen.getByText("Urgent")).toBeInTheDocument();
  });

  it("keeps an urgent bell switched on and locked", () => {
    mount();
    const bell = screen.getByRole("switch", { name: "Bell: Weather warning" });
    expect(bell).toBeChecked();
    expect(bell).toHaveAttribute("aria-disabled", "true");
    expect(
      screen.getByText("Urgent notifications always appear under the bell.")
    ).toBeInTheDocument();
  });

  it("saves one channel at once and shows the API's answer", async () => {
    mount();
    fireEvent.click(
      screen.getByRole("switch", { name: "Email: Tickets issued" })
    );
    expect(
      await screen.findByText("Saved. Tickets issued: email off.")
    ).toBeInTheDocument();
    expect(sent).toEqual([
      [{ event_key: "events.ticket_issued", email_enabled: false }],
    ]);
    expect(account).toBe(ANN);
    await waitFor(() =>
      expect(
        screen.getByRole("switch", { name: "Email: Tickets issued" })
      ).not.toBeChecked()
    );
    expect(reportError).not.toHaveBeenCalled();
  });

  it("says a refused change plainly and does not report it", async () => {
    reply = () =>
      HttpResponse.json({ detail: "'x' emails cannot" }, { status: 400 });
    mount();
    fireEvent.click(
      screen.getByRole("switch", { name: "Bell: Tickets issued" })
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "That notification cannot be turned off."
    );
    expect(reportError).not.toHaveBeenCalled();
  });

  it("says that another account is signed in now", async () => {
    const detail = "Nothing was done: another account is signed in now.";
    reply = () =>
      HttpResponse.json({ code: "account_changed", detail }, { status: 412 });
    mount();
    fireEvent.click(
      screen.getByRole("switch", { name: "Bell: Tickets issued" })
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(detail);
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports a server failure", async () => {
    reply = () => HttpResponse.json({ detail: "boom" }, { status: 500 });
    mount();
    fireEvent.click(
      screen.getByRole("switch", { name: "Bell: Tickets issued" })
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your choice could not be saved. Try again."
    );
    expect(reportError).toHaveBeenCalledWith(
      expect.anything(),
      "account-notification-preferences"
    );
  });

  it("says so when there is nothing to choose", () => {
    mount([]);
    expect(screen.getByText(NOTHING_TO_CHOOSE)).toBeInTheDocument();
  });
});
