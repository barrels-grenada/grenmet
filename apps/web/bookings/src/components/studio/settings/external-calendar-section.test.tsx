import type { ExternalCalendarFeedPublic } from "@barrelsgd/api-client";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const RE_ASK_A_MANAGER = /Ask someone who manages this calendar/u;
const RE_USE_REFRESH_NOW = /use Refresh now/u;
const actions = vi.hoisted(() => ({
  connectExternalCalendarAction: vi.fn(),
  refreshExternalCalendarAction: vi.fn(),
  removeExternalCalendarAction: vi.fn(),
  setExternalCalendarEnabledAction: vi.fn(),
}));
vi.mock(
  "@/app/studio/[orgSlug]/settings/external-calendar-actions",
  () => actions
);

import { ExternalCalendarSection } from "./external-calendar-section";

const RE_CALENDAR_LINKS_START_WITH_HTTPS =
  /Calendar links start with https:\/\//u;
const RE_SECRET = /secret/u;
const RE_CALENDAR_LINKS_START_WITH_HTTPS_6 = /Calendar links start with https/u;
const RE_CONNECTED_CALENDARS_COULD_NOT_BE_3 =
  /Connected calendars could not be loaded/u;
const RE_ACUITY_SCHEDULING = /Acuity Scheduling/u;
const RE_GOOGLE_CALENDAR_OPEN = /^Google Calendar: open/u;
const RE_APPLE_CALENDAR_ON_A_MAC = /Apple Calendar on a Mac/u;
const RE_LAST_READ_BUSINESS_CLOCK_AMERICA_3 =
  /Last read .* \(business clock, America\/Grenada\)/u;
const RE_BUSY_TIMES_FROM_THE_LAST =
  /Busy times from the last read still block bookings/u;
const RE_NOT_ONE_WE_CAN_READ = /not one we can read/u;
const RE_COULD_NOT_REACH_THIS_CALENDAR = /could not reach this calendar/u;
const RE_NOT_A_CALENDAR = /not a calendar/u;
const RE_LAST_READ_FAILED = /last read failed/u;
const RE_REPEATING_EVENTS_AFTER_THE_FIRST_3 =
  /Some repeating events could not be read in full/u;
const RE_SECRET_TOKEN = /secret-token/u;
const RE_FEED = /\/feed/u;
const RE_YOU_CAN_REFRESH_IT_AGAIN =
  /You can refresh it again in about a minute/u;
const RE_CALENDAR_CONNECTED_ITS_BUSY_TIMES_2 =
  /Calendar connected\. Its busy times/u;
const RE_COULD_NOT_BE_READ = /could not be read/u;
const RE_THREE_EVENTS_NOT_READ =
  /^3 events in this calendar could not be read/u;
const RE_ONE_EVENT_NOT_READ = /^1 event in this calendar could not be read/u;
const RE_CHECK_THOSE_EVENTS = /Check those events in your calendar app/u;
const RE_REFRESH_NOW_ONCE = /Refresh now/u;

const RE_CALENDAR_LINKS_START_WITH_HTTPS_3 = RE_CALENDAR_LINKS_START_WITH_HTTPS;
const RE_CALENDAR_LINKS_START_WITH_HTTPS_4 =
  RE_CALENDAR_LINKS_START_WITH_HTTPS_6;
const RE_CONNECTED_CALENDARS_COULD_NOT_BE_2 =
  RE_CONNECTED_CALENDARS_COULD_NOT_BE_3;
const RE_LAST_READ_BUSINESS_CLOCK_AMERICA_2 =
  RE_LAST_READ_BUSINESS_CLOCK_AMERICA_3;
const RE_REPEATING_EVENTS_AFTER_THE_FIRST_2 =
  RE_REPEATING_EVENTS_AFTER_THE_FIRST_3;
const RE_CALENDAR_CONNECTED_ITS_BUSY_TIMES =
  RE_CALENDAR_CONNECTED_ITS_BUSY_TIMES_2;

const RE_CALENDAR_LINKS_START_WITH_HTTPS_2 =
  RE_CALENDAR_LINKS_START_WITH_HTTPS_4;
const RE_CONNECTED_CALENDARS_COULD_NOT_BE =
  RE_CONNECTED_CALENDARS_COULD_NOT_BE_2;
const RE_LAST_READ_BUSINESS_CLOCK_AMERICA =
  RE_LAST_READ_BUSINESS_CLOCK_AMERICA_2;
const RE_REPEATING_EVENTS_AFTER_THE_FIRST =
  RE_REPEATING_EVENTS_AFTER_THE_FIRST_2;

const PROVIDER = "33333333-3333-4333-8333-333333333333";
const FEED = "66666666-6666-4666-8666-666666666666";
const ORG = "sea-salt";
const ZONE = "America/Grenada";

function feed(
  overrides: Partial<ExternalCalendarFeedPublic> = {}
): ExternalCalendarFeedPublic {
  return {
    id: FEED,
    provider_id: PROVIDER,
    url_masked: "calendar.example.com",
    enabled: true,
    stale_after_minutes: 60,
    last_attempt_at: "2026-11-30T12:00:00Z",
    last_success_at: "2026-11-30T12:00:00Z",
    last_error: null,
    recurring_skipped: 0,
    invalid_events: 0,
    stale: false,
    created_at: "2026-11-01T09:00:00Z",
    ...overrides,
  };
}

function section(
  overrides: Partial<Parameters<typeof ExternalCalendarSection>[0]> = {}
) {
  return render(
    <ExternalCalendarSection
      editable
      feed={null}
      orgSlug={ORG}
      providerId={PROVIDER}
      zone={ZONE}
      {...overrides}
    />
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  actions.connectExternalCalendarAction.mockImplementation(async () => ({
    status: "idle",
  }));
  actions.refreshExternalCalendarAction.mockImplementation(async () => ({
    status: "idle",
  }));
  actions.removeExternalCalendarAction.mockImplementation(async () => ({
    status: "idle",
  }));
  actions.setExternalCalendarEnabledAction.mockImplementation(async () => ({
    status: "idle",
  }));
});

describe("empty state and connect form", () => {
  it("says no calendar is connected and offers the link field for an owner", () => {
    section();
    expect(screen.getByText("No calendar connected")).toBeInTheDocument();
    const input = screen.getByLabelText("Calendar link (ICS)");
    expect(input).toHaveAttribute("type", "url");
    expect(input).toHaveAttribute("autocomplete", "off");
    expect(
      screen.getByRole("button", { name: "Connect calendar" })
    ).toBeInTheDocument();
  });

  it("tells a member who can connect, with no form", () => {
    section({ editable: false });
    expect(
      screen.getByText("An owner or admin can connect a calendar here.")
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Calendar link (ICS)")).toBeNull();
  });

  it("hints at https only, and never shows the typed address back", () => {
    section();
    const input = screen.getByLabelText("Calendar link (ICS)");
    fireEvent.change(input, {
      target: { value: "http://calendar.example.com/feed/secret" },
    });
    expect(
      screen.getByText(RE_CALENDAR_LINKS_START_WITH_HTTPS_3)
    ).toBeInTheDocument();
    expect(screen.queryByText(RE_SECRET)).toBeNull();

    fireEvent.change(input, {
      target: { value: "https://calendar.example.com/feed" },
    });
    expect(screen.queryByText(RE_CALENDAR_LINKS_START_WITH_HTTPS_2)).toBeNull();
  });

  it("says the list could not be loaded instead of hiding the section", () => {
    section({ unavailable: true });
    expect(
      screen.getByText(RE_CONNECTED_CALENDARS_COULD_NOT_BE)
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Calendar link (ICS)")).toBeNull();
    expect(
      screen.getByRole("heading", { name: "External calendar" })
    ).toBeInTheDocument();
  });

  it("keeps the where-to-find help for every provider tool", () => {
    section();
    expect(
      screen.getByText("Where to find the calendar link")
    ).toBeInTheDocument();
    expect(screen.getByText(RE_ACUITY_SCHEDULING)).toBeInTheDocument();
    expect(screen.getByText(RE_GOOGLE_CALENDAR_OPEN)).toBeInTheDocument();
    expect(screen.getByText(RE_APPLE_CALENDAR_ON_A_MAC)).toBeInTheDocument();
  });
});

describe("feed status", () => {
  it("shows Up to date after a recent read", () => {
    section({ feed: feed() });
    expect(screen.getByText("Up to date")).toBeInTheDocument();
    expect(
      screen.getByText(RE_LAST_READ_BUSINESS_CLOCK_AMERICA)
    ).toBeInTheDocument();
  });

  it("explains a stale calendar and that busy times keep blocking", () => {
    section({ feed: feed({ stale: true }) });
    expect(screen.getByText("Out of date")).toBeInTheDocument();
    expect(screen.getByText(RE_BUSY_TIMES_FROM_THE_LAST)).toBeInTheDocument();
  });

  it("shows the error wording for each code", () => {
    const cases: [string, RegExp][] = [
      ["unsafe_url", RE_NOT_ONE_WE_CAN_READ],
      ["fetch_failed", RE_COULD_NOT_REACH_THIS_CALENDAR],
      ["not_calendar", RE_NOT_A_CALENDAR],
      ["weird_code", RE_LAST_READ_FAILED],
    ];
    for (const [code, text] of cases) {
      const { unmount } = section({ feed: feed({ last_error: code }) });
      expect(screen.getByText("Could not read")).toBeInTheDocument();
      expect(screen.getByRole("alert")).toHaveTextContent(text);
      unmount();
    }
  });

  it("says it has never been read when there is no successful read yet", () => {
    section({
      feed: feed({ last_success_at: null, last_attempt_at: null }),
    });
    expect(screen.getByText("Not read yet")).toBeInTheDocument();
    expect(screen.getByText("Not read yet.")).toBeInTheDocument();
  });

  it("shows Off for a disabled feed", () => {
    section({ feed: feed({ enabled: false }) });
    expect(screen.getByText("Off")).toBeInTheDocument();
  });

  it("warns about skipped repeating events only when there are some", () => {
    const { unmount } = section({ feed: feed({ recurring_skipped: 3 }) });
    expect(
      screen.getByText(
        "Some repeating events could not be read in full, so some of their later times may not block slots. Block them with time off."
      )
    ).toBeInTheDocument();
    unmount();
    section({ feed: feed({ recurring_skipped: 0 }) });
    expect(screen.queryByText(RE_REPEATING_EVENTS_AFTER_THE_FIRST)).toBeNull();
  });
});

describe("the address", () => {
  it("shows only the host, even if a path reached the page", () => {
    const { container } = section({
      feed: feed({
        url_masked: "calendar.example.com/feed/secret-token-01",
      }),
    });
    expect(screen.getByText("calendar.example.com")).toBeInTheDocument();
    expect(container.textContent ?? "").not.toMatch(RE_SECRET_TOKEN);
    expect(container.textContent ?? "").not.toMatch(RE_FEED);
  });
});

describe("owner controls", () => {
  it("switches the feed by submitting its action with the next value", async () => {
    section({ feed: feed({ enabled: true }) });
    const toggle = screen.getByRole("switch");
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(actions.setExternalCalendarEnabledAction).toHaveBeenCalledWith(
        ORG,
        FEED,
        false,
        expect.anything(),
        expect.anything()
      )
    );
  });

  it("refreshes now with the feed id", async () => {
    section({ feed: feed() });
    fireEvent.click(screen.getByRole("button", { name: "Refresh now" }));
    await waitFor(() =>
      expect(actions.refreshExternalCalendarAction).toHaveBeenCalledWith(
        ORG,
        FEED,
        expect.anything(),
        expect.anything()
      )
    );
  });

  it("shows the cooldown message when a refresh comes back as 409", async () => {
    actions.refreshExternalCalendarAction.mockImplementation(async () => ({
      status: "error",
      kind: "conflict",
      message:
        "This calendar was read a moment ago. You can refresh it again in about a minute.",
      nextStep: "Wait about a minute, then refresh again.",
    }));
    section({ feed: feed() });
    fireEvent.click(screen.getByRole("button", { name: "Refresh now" }));
    expect(
      await screen.findByText(RE_YOU_CAN_REFRESH_IT_AGAIN)
    ).toBeInTheDocument();
  });

  it("asks before removing, and removes only on the confirm button", async () => {
    section({ feed: feed() });
    fireEvent.click(screen.getByRole("button", { name: "Remove calendar" }));
    expect(screen.getByText("Remove this calendar?")).toBeInTheDocument();
    expect(actions.removeExternalCalendarAction).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
    expect(screen.queryByText("Remove this calendar?")).toBeNull();
    expect(actions.removeExternalCalendarAction).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Remove calendar" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove calendar" }));
    await waitFor(() =>
      expect(actions.removeExternalCalendarAction).toHaveBeenCalledWith(
        ORG,
        FEED,
        expect.anything(),
        expect.anything()
      )
    );
  });
});

describe("closing the confirm step during a removal", () => {
  it("cannot close while the removal runs, so a late refusal stays visible", async () => {
    let refuse: (value: unknown) => void = () => undefined;
    actions.removeExternalCalendarAction.mockImplementation(
      () =>
        new Promise((resolve) => {
          refuse = resolve;
        })
    );
    section({ feed: feed() });
    fireEvent.click(screen.getByRole("button", { name: "Remove calendar" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove calendar" }));

    const keep = screen.getByRole("button", { name: "Keep it" });
    await waitFor(() => expect(keep).toBeDisabled());
    fireEvent.click(keep);
    expect(screen.getByText("Remove this calendar?")).toBeInTheDocument();

    act(() => {
      refuse({
        status: "error",
        kind: "forbidden",
        message: "You need admin access to change calendars.",
        nextStep:
          "Ask the business owner to make you an admin, then try again.",
      });
    });
    expect(
      await screen.findByText("You need admin access to change calendars.")
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Keep it" })).toBeEnabled();
  });
});

describe("results survive the card changing", () => {
  it("shows a refused remove inside the confirm step", async () => {
    actions.removeExternalCalendarAction.mockImplementation(async () => ({
      status: "error",
      kind: "forbidden",
      message: "You need admin access to change calendars.",
      nextStep: "Ask the business owner to make you an admin, then try again.",
    }));
    section({ feed: feed() });
    fireEvent.click(screen.getByRole("button", { name: "Remove calendar" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove calendar" }));
    const refusal = await screen.findByText(
      "You need admin access to change calendars."
    );
    // Inside the confirm panel, not below it, and announced as an alert.
    const panel = screen.getByText("Remove this calendar?").parentElement;
    expect(panel).not.toBeNull();
    expect(panel?.contains(refusal)).toBe(true);
    expect(refusal.closest("[role='alert']")).not.toBeNull();
  });

  it("shows a successful connect, which the card replaces on revalidation", async () => {
    actions.connectExternalCalendarAction.mockImplementation(async () => ({
      status: "success",
      message:
        "Calendar connected. Its busy times will be read within about 15 minutes, or use Refresh now.",
    }));
    section();
    fireEvent.change(screen.getByLabelText("Calendar link (ICS)"), {
      target: { value: "https://calendar.example.com/feed/secret-01.ics" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Connect calendar" }));
    expect(
      await screen.findByText(RE_CALENDAR_CONNECTED_ITS_BUSY_TIMES)
    ).toBeInTheDocument();
    expect(actions.connectExternalCalendarAction).toHaveBeenCalledWith(
      ORG,
      PROVIDER,
      expect.anything(),
      expect.anything()
    );
  });
});

describe("the action that ran last is the one shown", () => {
  function element(
    overrides: Partial<Parameters<typeof ExternalCalendarSection>[0]> = {}
  ) {
    return (
      <ExternalCalendarSection
        editable
        feed={null}
        orgSlug={ORG}
        providerId={PROVIDER}
        zone={ZONE}
        {...overrides}
      />
    );
  }

  it("shows a failed connect after a successful remove", async () => {
    actions.removeExternalCalendarAction.mockImplementation(async () => ({
      status: "success",
      message: "Calendar removed. Its busy times no longer block bookings.",
    }));
    actions.connectExternalCalendarAction.mockImplementation(async () => ({
      status: "error",
      kind: "invalid",
      message: "That address does not look like a calendar link.",
      nextStep:
        "Paste the full calendar (ICS) link from your booking tool, starting with https://.",
    }));
    const view = render(element({ feed: feed() }));
    fireEvent.click(screen.getByRole("button", { name: "Remove calendar" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove calendar" }));
    expect(
      await screen.findByText(
        "Calendar removed. Its busy times no longer block bookings."
      )
    ).toBeInTheDocument();

    // The card goes on revalidation; the connect form takes its place.
    view.rerender(element({ feed: null }));
    fireEvent.change(screen.getByLabelText("Calendar link (ICS)"), {
      target: { value: "https://calendar.example.com/feed/secret-02.ics" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Connect calendar" }));
    expect(
      await screen.findByText(
        "That address does not look like a calendar link."
      )
    ).toBeInTheDocument();
    expect(
      screen.queryByText(
        "Calendar removed. Its busy times no longer block bookings."
      )
    ).toBeNull();
  });

  it("shows the connect success after a remove, once the calendar is connected again", async () => {
    actions.removeExternalCalendarAction.mockImplementation(async () => ({
      status: "success",
      message: "Calendar removed. Its busy times no longer block bookings.",
    }));
    actions.connectExternalCalendarAction.mockImplementation(async () => ({
      status: "success",
      message:
        "Calendar connected. Its busy times will be read within about 15 minutes, or use Refresh now.",
    }));
    const view = render(element({ feed: feed() }));
    fireEvent.click(screen.getByRole("button", { name: "Remove calendar" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove calendar" }));
    expect(
      await screen.findByText(
        "Calendar removed. Its busy times no longer block bookings."
      )
    ).toBeInTheDocument();

    view.rerender(element({ feed: null }));
    fireEvent.change(screen.getByLabelText("Calendar link (ICS)"), {
      target: { value: "https://calendar.example.com/feed/secret-03.ics" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Connect calendar" }));
    expect(
      await screen.findByText(RE_CALENDAR_CONNECTED_ITS_BUSY_TIMES_2)
    ).toBeInTheDocument();
    expect(
      screen.queryByText(
        "Calendar removed. Its busy times no longer block bookings."
      )
    ).toBeNull();
  });
});

describe("one switch change at a time", () => {
  it("accepts the next switch change once the first has finished", async () => {
    actions.setExternalCalendarEnabledAction.mockImplementation(async () => ({
      status: "success",
      message: "Calendar changed.",
    }));
    section({ feed: feed({ enabled: true }) });
    fireEvent.click(screen.getByRole("switch"));
    await waitFor(() =>
      expect(actions.setExternalCalendarEnabledAction).toHaveBeenCalledTimes(1)
    );
    // The message is shown only once the change has finished.
    expect(await screen.findByText("Calendar changed.")).toBeInTheDocument();
    expect(screen.getByRole("switch")).toBeEnabled();
    fireEvent.click(screen.getByRole("switch"));
    await waitFor(() =>
      expect(actions.setExternalCalendarEnabledAction).toHaveBeenCalledTimes(2)
    );
  });

  it("sends a single change when the switch is clicked twice before it finishes", async () => {
    actions.setExternalCalendarEnabledAction.mockImplementation(
      () => new Promise(() => undefined)
    );
    section({ feed: feed({ enabled: true }) });
    const toggle = screen.getByRole("switch");
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(actions.setExternalCalendarEnabledAction).toHaveBeenCalledTimes(1)
    );
    expect(actions.setExternalCalendarEnabledAction).toHaveBeenCalledWith(
      ORG,
      FEED,
      false,
      expect.anything(),
      expect.anything()
    );
  });
});

describe("invalid events", () => {
  it("shows no message when every event could be read", () => {
    section({ feed: feed({ invalid_events: 0 }) });
    expect(screen.queryByText(RE_COULD_NOT_BE_READ)).toBeNull();
  });

  it("says how many events could not be read and what to do, on the calendar card", () => {
    section({ feed: feed({ invalid_events: 3 }) });
    const message = screen.getByText(RE_THREE_EVENTS_NOT_READ);
    expect(message).toHaveAttribute("role", "status");
    expect(message).toHaveTextContent(RE_CHECK_THOSE_EVENTS);
    expect(message).toHaveTextContent(RE_REFRESH_NOW_ONCE);
  });

  it("uses the singular for one event", () => {
    section({ feed: feed({ invalid_events: 1 }) });
    expect(screen.getByText(RE_ONE_EVENT_NOT_READ)).toBeInTheDocument();
  });
});

describe("read-only role", () => {
  it("shows the status and last read, with no switch, refresh or remove", () => {
    section({
      editable: false,
      feed: feed({ invalid_events: 2, recurring_skipped: 2 }),
    });
    expect(screen.getByText("Up to date")).toBeInTheDocument();
    expect(screen.getByText(RE_ASK_A_MANAGER)).toBeInTheDocument();
    expect(screen.queryByText(RE_USE_REFRESH_NOW)).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByRole("button", { name: "Refresh now" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Remove calendar" })
    ).toBeNull();
    expect(
      screen.getByText(RE_REPEATING_EVENTS_AFTER_THE_FIRST)
    ).toBeInTheDocument();
  });
});
