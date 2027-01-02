import { configureApiClient } from "@barrelsgd/api-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";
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
import { RestoreDeviceAlerts } from "./device-alerts";
import { NotificationBell } from "./notification-bell";
import { NotificationPreferences } from "./notification-preferences";

const APPROVAL_EMAIL = "Approval waiting for you, email";
const REQUEST_APPROVED_EMAIL = "Your request was approved, email";
const REQUEST_APPROVED_BELL = "Your request was approved, bell";
const FORECAST_BELL = "Forecast overdue, bell";
const GROUPED_COUNT = "×3";
const URGENT_LABEL = /^Urgent: Forecast is overdue/u;
const REPEATED_WORDS = /repeated 3 times/u;

const BASE = "http://localhost";
const BELL_UNREAD = /Notifications, 2 unread/u;

const unreadItem = {
  id: "n1",
  event_key: "workflow.step_awaiting",
  title: "Leave request waiting for your approval",
  body: "Jane Charles — Vacation, 12 Oct 2026 to 16 Oct 2026",
  link_path: null,
  entity_type: "leave_request",
  entity_id: "l1",
  repeat_count: 1,
  urgent: false,
  read_at: null,
  created_at: new Date().toISOString(),
};

const server = setupServer(
  http.get(`${BASE}/api/v1/push/vapid-public-key`, () =>
    HttpResponse.json({ enabled: false })
  ),
  http.get(`${BASE}/api/v1/notifications/unread-count`, () =>
    HttpResponse.json({ count: 2 })
  ),
  http.get(`${BASE}/api/v1/notifications`, () =>
    HttpResponse.json({
      data: [unreadItem],
      count: 1,
      page: 1,
      size: 8,
      total_pages: 1,
    })
  )
);

beforeAll(() => {
  configureApiClient({ baseURL: BASE });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function wrap(node: ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>{node}</QueryClientProvider>
  );
}

describe("NotificationBell", () => {
  it("shows the unread count and marks an item read when opened", async () => {
    const marked: string[] = [];
    server.use(
      http.post(`${BASE}/api/v1/notifications/:id/read`, ({ params }) => {
        marked.push(String(params.id));
        return HttpResponse.json({
          ...unreadItem,
          read_at: new Date().toISOString(),
        });
      })
    );
    wrap(<NotificationBell />);

    const bell = await screen.findByRole("button", { name: BELL_UNREAD });
    expect(bell).toHaveTextContent("2");
    fireEvent.click(bell);
    fireEvent.click(await screen.findByText(unreadItem.title));

    await waitFor(() => expect(marked).toEqual(["n1"]));
  });

  it("says so when the notifications could not be marked as read", async () => {
    const failed = vi.spyOn(toast, "error");
    server.use(
      http.post(`${BASE}/api/v1/notifications/read-all`, () =>
        HttpResponse.error()
      )
    );
    wrap(<NotificationBell />);

    fireEvent.click(await screen.findByRole("button", { name: BELL_UNREAD }));
    const readAll = await screen.findByRole("button", {
      name: "Mark all read",
    });
    fireEvent.click(readAll);

    await waitFor(() =>
      expect(failed).toHaveBeenCalledWith(
        "The notifications could not be marked as read. Try again."
      )
    );
    expect(readAll).toBeEnabled();
    failed.mockRestore();
  });
});

describe("NotificationBell grouping", () => {
  it("shows how many repeats a grouped notification stands for", async () => {
    server.use(
      http.get(`${BASE}/api/v1/notifications`, () =>
        HttpResponse.json({
          data: [{ ...unreadItem, repeat_count: 3 }],
          count: 1,
          page: 1,
          size: 8,
          total_pages: 1,
        })
      )
    );
    wrap(<NotificationBell />);

    fireEvent.click(await screen.findByRole("button", { name: BELL_UNREAD }));

    const badge = await screen.findByText(GROUPED_COUNT);
    expect(badge).toBeInTheDocument();
    // Screen readers skip the symbol and hear the plain-words version.
    expect(badge).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByText(REPEATED_WORDS)).toHaveClass("sr-only");
  });
});

describe("NotificationBell urgency", () => {
  it("marks an urgent notification with the word Urgent, not only colour", async () => {
    server.use(
      http.get(`${BASE}/api/v1/notifications`, () =>
        HttpResponse.json({
          data: [
            { ...unreadItem, id: "n2", title: "Calm one" },
            { ...unreadItem, urgent: true, title: "Forecast is overdue" },
          ],
          count: 2,
          page: 1,
          size: 8,
          total_pages: 1,
        })
      )
    );
    wrap(<NotificationBell />);

    fireEvent.click(await screen.findByRole("button", { name: BELL_UNREAD }));

    await screen.findByText("Forecast is overdue", { exact: false });
    expect(screen.getAllByText("Urgent")).toHaveLength(1);
    // The link name reads "Urgent: Forecast is overdue", not "UrgentForecast...".
    expect(screen.getByText("Urgent").parentElement?.textContent).toMatch(
      URGENT_LABEL
    );
  });
});

describe("NotificationPreferences", () => {
  it("saves an email opt-out and locks approval requests on", async () => {
    const saved: unknown[] = [];
    const prefs = [
      {
        event_key: "workflow.step_awaiting",
        label: "Approval waiting for you",
        description: "A request has reached a step you can approve.",
        email_mutable: false,
        email_enabled: true,
        bell_mutable: true,
        bell_enabled: true,
        urgent: false,
      },
      {
        event_key: "workflow.approved",
        label: "Your request was approved",
        description: "Your request completed its approval chain.",
        email_mutable: true,
        email_enabled: true,
        bell_mutable: true,
        bell_enabled: true,
        urgent: false,
      },
      {
        event_key: "gms.forecast_overdue",
        label: "Forecast overdue",
        description: "A scheduled forecast has not been issued.",
        email_mutable: true,
        email_enabled: true,
        bell_mutable: false,
        bell_enabled: true,
        urgent: true,
      },
    ];
    server.use(
      http.get(`${BASE}/api/v1/notifications/preferences`, () =>
        HttpResponse.json(prefs)
      ),
      http.put(
        `${BASE}/api/v1/notifications/preferences`,
        async ({ request }) => {
          saved.push(await request.json());
          return HttpResponse.json([
            prefs[0],
            { ...prefs[1], email_enabled: false },
            prefs[2],
          ]);
        }
      )
    );
    wrap(<NotificationPreferences />);

    const locked = await screen.findByRole("switch", {
      name: APPROVAL_EMAIL,
    });
    expect(
      screen.queryByRole("switch", { name: "Alerts on this device" })
    ).toBeNull();
    expect(locked).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("switch", { name: FORECAST_BELL })).toHaveAttribute(
      "aria-disabled",
      "true"
    );
    expect(screen.getByText("Urgent")).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("switch", { name: REQUEST_APPROVED_EMAIL })
    );

    await waitFor(() =>
      expect(saved).toEqual([
        [{ event_key: "workflow.approved", email_enabled: false }],
      ])
    );
  });

  it("saves a bell choice on its own", async () => {
    const saved: unknown[] = [];
    const prefs = [
      {
        event_key: "workflow.approved",
        label: "Your request was approved",
        description: "Your request completed its approval chain.",
        email_mutable: true,
        email_enabled: true,
        bell_mutable: true,
        bell_enabled: true,
        urgent: false,
      },
    ];
    server.use(
      http.get(`${BASE}/api/v1/notifications/preferences`, () =>
        HttpResponse.json(prefs)
      ),
      http.put(
        `${BASE}/api/v1/notifications/preferences`,
        async ({ request }) => {
          saved.push(await request.json());
          return HttpResponse.json([{ ...prefs[0], bell_enabled: false }]);
        }
      )
    );
    wrap(<NotificationPreferences />);

    fireEvent.click(
      await screen.findByRole("switch", { name: REQUEST_APPROVED_BELL })
    );

    await waitFor(() =>
      expect(saved).toEqual([
        [{ event_key: "workflow.approved", bell_enabled: false }],
      ])
    );
  });
});

describe("Device alerts", () => {
  afterEach(() => vi.unstubAllGlobals());
  function setup() {
    const event = {
      event_key: "notice",
      label: "Notice",
      description: "An update",
      bell_enabled: true,
      email_enabled: true,
      email_mutable: true,
      bell_mutable: true,
      push_enabled: false,
    };
    const saved: unknown[] = [];
    server.use(
      http.get(`${BASE}/api/v1/push/vapid-public-key`, () =>
        HttpResponse.json({ enabled: true, public_key: "AQID" })
      ),
      http.get(`${BASE}/api/v1/notifications/preferences`, () =>
        HttpResponse.json([event])
      ),
      http.put(
        `${BASE}/api/v1/notifications/preferences`,
        async ({ request }) => {
          saved.push(await request.json());
          return HttpResponse.json([{ ...event, push_enabled: true }]);
        }
      ),
      http.post(`${BASE}/api/v1/push/me/subscriptions`, () =>
        HttpResponse.json({ message: "On" })
      ),
      http.delete(`${BASE}/api/v1/push/me/subscriptions`, () =>
        HttpResponse.json({ message: "Off" })
      )
    );
    wrap(<NotificationPreferences />);
    return saved;
  }
  it("explains unavailable alerts", async () => {
    setup();
    expect(
      await screen.findByText("This browser does not support alerts.")
    ).toBeInTheDocument();
  });
  it("explains how to undo a block", async () => {
    vi.stubGlobal("Notification", { permission: "denied" });
    vi.stubGlobal("PushManager", vi.fn());
    vi.stubGlobal("navigator", { serviceWorker: {} });
    setup();
    expect(
      await screen.findByText(
        "Blocked. Allow notifications for this site in your browser settings, then reload."
      )
    ).toBeInTheDocument();
  });
  it("explains installation on iPhone before checking support", async () => {
    vi.stubGlobal("navigator", { userAgent: "iPhone" });
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    setup();
    expect(
      await screen.findByText(
        "In Safari, choose Share, then Add to Home Screen. Open the app from there to enable alerts."
      )
    ).toBeInTheDocument();
  });
  it.each([
    ["granted", true, 1],
    ["granted", false, 0],
    ["default", true, 0],
    ["denied", true, 0],
  ] as const)(
    "silently restores for permission %s and existing subscription %s",
    async (permission, existing, calls) => {
      const requestPermission = vi.fn();
      const checked = vi.fn();
      const endpoint = "https://fcm.googleapis.com/existing";
      server.use(
        http.post(
          `${BASE}/api/v1/push/me/subscriptions/status`,
          async ({ request }) => {
            checked(await request.json());
            return HttpResponse.json({ enabled: true });
          }
        )
      );
      vi.stubGlobal("Notification", { permission, requestPermission });
      vi.stubGlobal("PushManager", vi.fn());
      const getSubscription = vi
        .fn()
        .mockResolvedValue(existing ? { endpoint } : null);
      vi.stubGlobal("navigator", {
        serviceWorker: {
          getRegistration: async () => ({ pushManager: { getSubscription } }),
        },
      });
      wrap(<RestoreDeviceAlerts />);
      if (calls)
        await waitFor(() => expect(checked).toHaveBeenCalledWith({ endpoint }));
      else if (permission === "granted")
        await waitFor(() => expect(getSubscription).toHaveBeenCalled());
      else expect(getSubscription).not.toHaveBeenCalled();
      expect(checked).toHaveBeenCalledTimes(calls);
      expect(requestPermission).not.toHaveBeenCalled();
    }
  );
  it("asks on a press and saves device and event separately", async () => {
    const requestPermission = vi.fn().mockResolvedValue("granted");
    const subscription = {
      unsubscribe: vi.fn().mockResolvedValue(true),
      endpoint: "https://fcm.googleapis.com/abc",
      toJSON: () => ({ keys: { auth: "aaaaaaaa", p256dh: "bbbbbbbb" } }),
    };
    const old = {
      endpoint: "https://fcm.googleapis.com/old",
      unsubscribe: vi.fn().mockResolvedValue(true),
    };
    server.use(
      http.post(`${BASE}/api/v1/push/me/subscriptions/status`, () =>
        HttpResponse.json({ enabled: false })
      )
    );
    const registration = {
      pushManager: {
        getSubscription: vi
          .fn()
          .mockResolvedValueOnce(old)
          .mockResolvedValueOnce(old)
          .mockResolvedValue(subscription),
        subscribe: vi.fn().mockResolvedValue(subscription),
      },
    };
    vi.stubGlobal("Notification", { permission: "granted", requestPermission });
    vi.stubGlobal("PushManager", vi.fn());
    vi.stubGlobal("navigator", {
      ...navigator,
      serviceWorker: {
        register: vi.fn().mockResolvedValue(registration),
        ready: Promise.resolve(registration),
        getRegistration: vi
          .fn()

          .mockImplementation(async () => registration),
      },
    });
    const saved = setup();
    const device = await screen.findByRole("switch", {
      name: "Alerts on this device",
    });
    await waitFor(() =>
      expect(device).not.toHaveAttribute("aria-disabled", "true")
    );
    expect(requestPermission).not.toHaveBeenCalled();
    fireEvent.click(device);
    await waitFor(() => expect(device).toHaveAttribute("aria-checked", "true"));
    expect(old.unsubscribe).toHaveBeenCalledBefore(
      registration.pushManager.subscribe
    );
    fireEvent.click(screen.getByRole("switch", { name: "Notice, push" }));
    await waitFor(() =>
      expect(saved).toEqual([[{ event_key: "notice", push_enabled: true }]])
    );
    fireEvent.click(device);
    await waitFor(() =>
      expect(device).toHaveAttribute("aria-checked", "false")
    );
    expect(subscription.unsubscribe).toHaveBeenCalledOnce();
  });
});
