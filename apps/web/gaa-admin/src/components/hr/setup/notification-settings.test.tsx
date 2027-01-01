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
import { NotificationSettings } from "./notification-settings";

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const EDIT_REMINDER = /Edit Approval reminder/u;
const ALWAYS_NOTIFIED = /Always notified: cap-admin, management/u;
const DOMAIN_LIMIT = /limited to barrels.gd/u;
const EMAIL_SWITCH = "Approval reminder by email";

const BASE = "http://localhost";

const overdue = {
  event_key: "workflow.step_overdue",
  label: "Approval reminder",
  description: "A request has waited too long for your approval.",
  audience: "The approvers of the waiting step",
  variables: ["request_type", "days_waiting"],
  email_mutable: true,
  default_roles: [],
  enabled: true,
  email_enabled: true,
  recipient_roles: [],
  title_template: "Reminder: {{ request_type }}",
  body_template: "{{ summary }}",
  default_title_template: "Reminder: {{ request_type }}",
  default_body_template: "{{ summary }}",
  params: {
    remind_after_days: 2,
    escalate_after_days: null,
    expiry_days_before: null,
  },
  customised: false,
  snoozable: true,
};

const SETTINGS = {
  organisation_id: "gaa",
  allowed_domains: ["barrels.gd"],
  events: [overdue],
  unreachable: [{ user_id: "u9", name: "Pat Moore", email: "pat@gmail.com" }],
};

const urgentEvent = {
  ...overdue,
  event_key: "wxwatch.receiver_stalled",
  label: "Receiver stalled",
  description: "A receiver stopped sending.",
  snoozable: false,
  default_roles: ["cap-admin", "management"],
  recipient_roles: ["cap-admin", "duty-forecaster", "management"],
};
const approvalEvent = {
  ...overdue,
  event_key: "workflow.step_waiting",
  label: "Approval waiting",
  description: "A request awaits you.",
  email_mutable: false,
};

const server = setupServer(
  http.get(`${BASE}/api/v1/notifications/settings`, () =>
    HttpResponse.json(SETTINGS)
  ),
  http.get(`${BASE}/api/v1/notifications/snoozes`, () => HttpResponse.json([]))
);

beforeAll(() => {
  configureApiClient({ baseURL: BASE });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => {
  server.resetHandlers();
  vi.clearAllMocks();
});
afterAll(() => server.close());

function renderSettings() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <NotificationSettings />
    </QueryClientProvider>
  );
}

describe("NotificationSettings", () => {
  it("lists events and staff who cannot receive email", async () => {
    renderSettings();
    expect(await screen.findByText(overdue.description)).toBeInTheDocument();
    expect(screen.getByText(DOMAIN_LIMIT)).toBeInTheDocument();
    expect(screen.getByText("pat@gmail.com")).toBeInTheDocument();
  });

  it("saves a changed reminder timing", async () => {
    const saved: Record<string, unknown>[] = [];
    server.use(
      http.put(
        `${BASE}/api/v1/notifications/settings/:key`,
        async ({ request }) => {
          const body = (await request.json()) as Record<string, unknown>;
          saved.push(body);
          return HttpResponse.json({ ...overdue, ...body, customised: true });
        }
      )
    );
    renderSettings();

    await screen.findByText(overdue.description);
    fireEvent.click(screen.getByRole("button", { name: EDIT_REMINDER }));
    fireEvent.change(
      await screen.findByLabelText("Remind the approver after (days)"),
      { target: { value: "3" } }
    );
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]).toMatchObject({
      enabled: true,
      params: { remind_after_days: 3 },
    });
  });

  it("keeps fixed wording read-only while saving other settings", async () => {
    const fixed = { ...overdue, fixed_text: true };
    const saved: Record<string, unknown>[] = [];
    server.use(
      http.get(`${BASE}/api/v1/notifications/settings`, () =>
        HttpResponse.json({ ...SETTINGS, events: [fixed] })
      ),
      http.put(
        `${BASE}/api/v1/notifications/settings/:key`,
        async ({ request }) => {
          saved.push((await request.json()) as Record<string, unknown>);
          return HttpResponse.json(fixed);
        }
      )
    );
    renderSettings();

    fireEvent.click(await screen.findByRole("button", { name: EDIT_REMINDER }));
    expect(await screen.findByLabelText("Title")).toHaveAttribute("readonly");
    expect(screen.getByLabelText("Message")).toHaveAttribute("readonly");
    fireEvent.change(
      screen.getByLabelText("Remind the approver after (days)"),
      {
        target: { value: "3" },
      }
    );
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]).toMatchObject({
      title_template: fixed.title_template,
      body_template: fixed.body_template,
      params: { remind_after_days: 3 },
    });
  });

  it("keeps an urgent notification switched on", async () => {
    server.use(
      http.get(`${BASE}/api/v1/notifications/settings`, () =>
        HttpResponse.json({
          organisation_id: "gaa",
          allowed_domains: [],
          unreachable: [],
          events: [{ ...overdue, snoozable: false }],
        })
      )
    );
    renderSettings();
    const on = await screen.findByRole("switch", {
      name: `${overdue.label} on`,
    });
    expect(on).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText("Urgent: always on.")).toBeInTheDocument();
  });

  it("saves an urgent notification as on even if it was stored off", async () => {
    const saved: Record<string, unknown>[] = [];
    server.use(
      http.get(`${BASE}/api/v1/notifications/settings`, () =>
        HttpResponse.json({
          ...SETTINGS,
          events: [{ ...overdue, enabled: false, snoozable: false }],
        })
      ),
      http.put(
        `${BASE}/api/v1/notifications/settings/:key`,
        async ({ request }) => {
          const body = (await request.json()) as Record<string, unknown>;
          saved.push(body);
          return HttpResponse.json({ ...overdue, ...body, snoozable: false });
        }
      )
    );
    renderSettings();

    await screen.findByText(overdue.description);
    fireEvent.click(screen.getByRole("button", { name: EDIT_REMINDER }));
    fireEvent.change(
      await screen.findByLabelText("Remind the approver after (days)"),
      { target: { value: "3" } }
    );
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]).toMatchObject({ enabled: true });
  });

  it("flips a switch before the save answers", async () => {
    let answer: () => void = () => undefined;
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    server.use(
      http.put(
        `${BASE}/api/v1/notifications/settings/:key`,
        async ({ request }) => {
          const body = (await request.json()) as Record<string, unknown>;
          await answered;
          return HttpResponse.json({ ...overdue, ...body });
        }
      )
    );
    renderSettings();
    const email = await screen.findByRole("switch", { name: EMAIL_SWITCH });
    expect(email).toBeChecked();

    fireEvent.click(email);

    await waitFor(() => expect(email).not.toBeChecked());
    answer();
  });

  it("rolls a switch back and explains when the save fails", async () => {
    let answer: () => void = () => undefined;
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    server.use(
      http.put(`${BASE}/api/v1/notifications/settings/:key`, async () => {
        await answered;
        return HttpResponse.json({ detail: "Not allowed" }, { status: 403 });
      })
    );
    renderSettings();
    const email = await screen.findByRole("switch", { name: EMAIL_SWITCH });

    fireEvent.click(email);
    await waitFor(() => expect(email).not.toBeChecked());
    answer();

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(email).toBeChecked());
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("locks the default roles and the email switch of an urgent event", async () => {
    server.use(
      http.get(`${BASE}/api/v1/notifications/settings`, () =>
        HttpResponse.json({
          ...SETTINGS,
          events: [urgentEvent, approvalEvent],
        })
      )
    );
    renderSettings();

    await screen.findByText(urgentEvent.description);
    expect(screen.getAllByText("Always emailed")).toHaveLength(2);
    expect(
      screen.getByRole("switch", { name: "Receiver stalled by email" })
    ).toHaveAttribute("aria-disabled", "true");
    expect(
      screen.getByRole("switch", { name: "Approval waiting by email" })
    ).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText("cap-admin (locked)")).toBeInTheDocument();
    expect(screen.getByText("management (locked)")).toBeInTheDocument();
    expect(screen.getByText("duty-forecaster")).toBeInTheDocument();
  });

  it("sends the locked roles with the added ones when an urgent event is edited", async () => {
    const saved: Record<string, unknown>[] = [];
    server.use(
      http.get(`${BASE}/api/v1/notifications/settings`, () =>
        HttpResponse.json({ ...SETTINGS, events: [urgentEvent] })
      ),
      http.put(
        `${BASE}/api/v1/notifications/settings/:key`,
        async ({ request }) => {
          saved.push((await request.json()) as Record<string, unknown>);
          return HttpResponse.json(urgentEvent);
        }
      )
    );
    renderSettings();

    await screen.findByText(urgentEvent.description);
    fireEvent.click(
      screen.getByRole("button", { name: "Edit Receiver stalled" })
    );
    const roles = await screen.findByLabelText("Also notify roles");
    expect(roles).toHaveValue("duty-forecaster");
    expect(screen.getByText(ALWAYS_NOTIFIED)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]).toMatchObject({
      recipient_roles: ["cap-admin", "management", "duty-forecaster"],
    });
  });

  it("never sends an empty role list for an urgent event with no extra roles", async () => {
    const saved: Record<string, unknown>[] = [];
    const bare = {
      ...urgentEvent,
      recipient_roles: ["cap-admin", "management"],
    };
    server.use(
      http.get(`${BASE}/api/v1/notifications/settings`, () =>
        HttpResponse.json({ ...SETTINGS, events: [bare] })
      ),
      http.put(
        `${BASE}/api/v1/notifications/settings/:key`,
        async ({ request }) => {
          saved.push((await request.json()) as Record<string, unknown>);
          return HttpResponse.json(bare);
        }
      )
    );
    renderSettings();

    await screen.findByText(bare.description);
    fireEvent.click(
      screen.getByRole("button", { name: "Edit Receiver stalled" })
    );
    expect(await screen.findByLabelText("Also notify roles")).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]).toMatchObject({
      recipient_roles: ["cap-admin", "management"],
    });
  });
});
