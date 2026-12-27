import type { CapAlertPublicView } from "@barrelsgd/api-client";
import { act, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WarningPage from "@/app/(pages)/alerts/[identifier]/page";
import { Header } from "@/components/header";
import { WarningTakeover } from "@/components/home/warning-takeover";
import { KeepCurrent } from "@/components/keep-current";
import { LinkedAlert } from "@/components/linked-alert";
import {
  AlertGroups,
  NO_SMALL_CRAFT_WARNING,
} from "@/components/pages/alert-groups";
import { ExerciseBanner } from "@/components/pages/exercise-banner";
import { GreenAlertList } from "@/components/pages/green-alerts";
import { WarningStatusBand } from "@/components/pages/warning-status-band";
import { AlertLists } from "@/components/pages/warnings-status";
import { fetchPublicAlert } from "@/lib/cap";
import type { AlertsResult } from "@/lib/cap-alerts";
import { warningVersion } from "@/lib/cap-alerts";
import { fetchEventIcons } from "@/lib/event-icons";
import type { GreenAlerts } from "@/lib/green-alerts";

/**
 * A page that gets no answer keeps its last warnings under a notice. A warning whose own
 * end has passed is not shown as in force, on any surface, and nothing says all clear.
 */
vi.mock("next/navigation", () => ({
  notFound: vi.fn(),
  redirect: vi.fn(),
  usePathname: () => "/",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/components/theme-toggle", () => ({ ThemeToggle: () => null }));
vi.mock("@/lib/cap", () => ({ fetchPublicAlert: vi.fn() }));
vi.mock("@/lib/event-icons", () => ({
  fetchEventIcons: vi.fn(async () => null),
}));

const START = Date.parse("2027-02-02T12:00:00Z");
const at = (seconds: number) => new Date(START + seconds * 1000).toISOString();
const pass = (seconds: number) =>
  act(() => vi.advanceTimersByTimeAsync(seconds * 1000));

const warning = (identifier: string, ends: number, severity = "Extreme") => ({
  areas: [`Area ${identifier}`],
  event: `Wind ${identifier}`,
  expires: at(ends),
  headline: `Strong wind ${identifier}`,
  identifier,
  severity,
  status: "Actual",
});
const read = (...alerts: ReturnType<typeof warning>[]) =>
  ({
    activeCount: alerts.length,
    groups: [{ alerts, name: "Wind" }],
    later: [],
    status: "ok",
  }) as AlertsResult;

function openPage(alerts: AlertsResult, children?: ReactNode) {
  return render(
    <>
      <KeepCurrent alerts={alerts} readAt={START} />
      <Header alerts={alerts} green={{ status: "unavailable" }} />
      <main>
        <WarningTakeover alerts={alerts} />
        <WarningStatusBand alerts={alerts} checkedAt={new Date(START)} />
        <AlertGroups result={alerts} />
        {children}
      </main>
    </>
  );
}

const IN_FORCE = /take action now|be prepared|in effect now/iu;
const ALL_CLEAR = /no active alerts|no warnings or watches|no alerts in/iu;
const NOT_YET = /starts? later|in effect yet/u;
const NOTHING =
  /no active alerts|none in effect|there are no alerts in|alerts OK|no small craft warning|no green alerts|all clear:/iu;
const CARD = /Strong wind a/u;
const text = () => document.body.textContent ?? "";

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("down")));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("an open page without an answer", () => {
  it("shows no warning as in force past its own end, and no all-clear", async () => {
    openPage(read(warning("a", 60)));
    await pass(59);
    expect(text()).toMatch(IN_FORCE);
    expect(screen.queryByText("Ended")).toBeNull();

    await pass(1);
    expect(text()).not.toMatch(IN_FORCE);
    expect(text()).not.toMatch(ALL_CLEAR);
    expect(screen.getAllByText("Alerts unavailable").length).toBeGreaterThan(0);
    // Its card stays, marked: the reader can still see what it was.
    const card = screen.getByRole("link", { name: CARD });
    expect(within(card).getByText("Ended")).toBeInTheDocument();
  });

  it("goes on with the warnings that have not ended", async () => {
    openPage(read(warning("a", 60), warning("b", 600, "Severe")));
    expect(screen.getAllByText("Take action now · 2 active").length).toBe(4);
    await pass(60);
    expect(screen.queryByText("Take action now · 2 active")).toBeNull();
    expect(screen.getAllByText("Be prepared · 1 active").length).toBe(4);
    expect(screen.getAllByText("Ended")).toHaveLength(1);
  });

  it("follows the site's clock, not a phone's that is wrong", async () => {
    vi.setSystemTime(START + 3_600_000);
    openPage(read(warning("a", 60)));
    await pass(59);
    expect(screen.queryByText("Ended")).toBeNull();
    expect(screen.getAllByRole("status")[0]).toHaveTextContent(
      "Last update: Today at 8:00 a.m."
    );
    await pass(1);
    expect(screen.getByText("Ended")).toBeInTheDocument();
  });

  it("puts the notice before everything that shows a warning", async () => {
    const { container } = openPage(read(warning("a", 600)));
    await pass(30);
    const notice = container.querySelector("#stopped-updating");
    expect(container.firstElementChild).toBe(notice);
    expect(notice).toHaveTextContent("Last update: Today at 8:00 a.m.");
    expect(notice).toHaveTextContent("Warnings may have changed");
  });

  it("takes only the warnings that ended out of the sentence about others", async () => {
    openPage(
      read(warning("a", 60), warning("b", 600)),
      <AlertGroups
        only={["Marine / Small Craft"]}
        result={read(warning("a", 60), warning("b", 600))}
      />
    );
    expect(text()).toContain("Other warnings in effect: Wind a, Wind b.");
    await pass(60);
    expect(text()).toContain("Other warnings in effect: Wind b.");
    await pass(540);
    expect(text()).not.toContain("Other warnings in effect");
  });

  const planned = (starts: number, ...now: ReturnType<typeof warning>[]) =>
    ({
      ...read(...now),
      later: [{ ...warning("p", 600), group: "Wind", starts: at(starts) }],
    }) as AlertsResult;

  it("never says that a planned warning is still to come after its start", async () => {
    const drill = { ...warning("d", 600), status: "Exercise" };
    openPage(
      planned(60),
      <>
        <AlertGroups only={["Marine / Small Craft"]} result={planned(60)} />
        <ExerciseBanner
          result={{ ...planned(60, drill), activeCount: 0 } as AlertsResult}
        />
      </>
    );
    await pass(29);
    expect(text()).toContain("Nothing listed here is in effect yet.");
    await pass(30);
    expect(text()).toContain("Other warnings that start later: Wind p.");
    expect(text()).toContain("A real warning starts later.");
    await pass(1);
    expect(text()).not.toMatch(NOT_YET);
    expect(text()).not.toMatch(ALL_CLEAR);
    expect(text()).toContain("This page can't tell what is in effect now.");
    expect(text()).toContain("Other warnings with a start time: Wind p.");
    expect(screen.getAllByText("Alerts unavailable").length).toBeGreaterThan(0);
  });

  it.each([
    ["Severe", "Alerts unavailable"],
    ["Extreme", "Take action now · 1 active"],
  ])(
    "a planned red warning starts beside one that is %s",
    async (now, status) => {
      openPage(planned(60, warning("a", 600, now)));
      await pass(60);
      expect(screen.getAllByText(status).length).toBeGreaterThan(0);
    }
  );

  it("says nowhere that nothing is in effect, also when nothing ends", async () => {
    const none: AlertsResult = { activeCount: 0, groups: [], status: "ok" };
    const green = {
      complete: true,
      information: [
        { href: null, id: "i", title: "Rough seas", when: "Today" },
      ],
      items: [],
      other: 0,
      status: "ok",
    } as unknown as GreenAlerts;
    const complete = {
      complete: true,
      count: 0,
      other: 0,
      status: "ok",
    } as const;
    const checklist = await AlertLists({
      alerts: none,
      green: Promise.resolve({ ...green, information: [] } as GreenAlerts),
    });
    render(
      <>
        <KeepCurrent alerts={none} readAt={START} />
        <Header alerts={none} green={complete} />
        <WarningStatusBand
          alerts={none}
          checkedAt={new Date(START)}
          green={complete}
        />
        {checklist}
        <AlertGroups result={none} />
        <AlertGroups
          emptyLabel={NO_SMALL_CRAFT_WARNING}
          only={["Marine / Small Craft"]}
          result={none}
        />
        <GreenAlertList green={green} />
      </>
    );
    await pass(29);
    expect(text()).toMatch(NOTHING);
    expect(screen.getAllByText("No active alerts").length).toBeGreaterThan(1);
    expect(screen.getAllByText("none in effect")).toHaveLength(2);
    await pass(1);
    expect(text()).not.toMatch(NOTHING);
    expect(screen.getAllByText("Alerts unavailable").length).toBeGreaterThan(1);
    expect(screen.getAllByText("unavailable")).toHaveLength(2);
    expect(text()).toContain("All clear issued: Rough seas");
  });

  it("judges nothing by itself while the site answers", async () => {
    const alerts = read(warning("a", 60));
    vi.stubGlobal("fetch", async () =>
      Response.json({ version: warningVersion(alerts) })
    );
    openPage(alerts);
    await pass(90);
    expect(screen.queryByText("Ended")).toBeNull();
  });
});

const PART = {
  certainty: "Likely",
  effective: at(-600),
  event: "Wind",
  language: "en",
  severity: "Severe",
};
const oneWarning = {
  identifier: "a",
  info: [
    ["Grenada", 60],
    ["Carriacou", 120],
  ].map(([area, ends], sequence) => ({
    ...PART,
    areas: [{ area_desc: area }],
    description: `Gusts in ${area}`,
    expires: at(Number(ends)),
    headline: `Strong wind in ${area}`,
    id: `part-${sequence}`,
    instruction: `Stay inside in ${area}`,
    sequence,
  })),
  lifecycle_state: "PUBLISHED",
  msg_type: "Alert",
  sent: at(-600),
  status: "Actual",
} as unknown as CapAlertPublicView;

describe("one warning on an open page without an answer", () => {
  it.each([
    [
      "its own page",
      () =>
        WarningPage({
          params: Promise.resolve({ identifier: "a" }),
          searchParams: Promise.resolve({}),
        }),
    ],
    ["the box in a post", () => LinkedAlert({ identifier: "a" })],
  ])("%s drops each part at its end", async (_name, page) => {
    vi.mocked(fetchPublicAlert).mockResolvedValue({
      alert: oneWarning,
      status: "ok",
    });
    render(
      <>
        <KeepCurrent alerts={read(warning("a", 60))} readAt={START} />
        {await page()}
      </>
    );
    await pass(59);
    expect(text()).toContain("Strong wind in Grenada");
    await pass(1);
    expect(text()).not.toContain("wind in Grenada");
    expect(text()).toContain("Strong wind in Carriacou");
    expect(text()).not.toContain("Ended");
    await pass(60);
    expect(text()).toContain("Ended");
    expect(text()).not.toContain("What to do");
  });

  it("shows a worse part from its start", async () => {
    const [first, second] = oneWarning.info ?? [];
    vi.mocked(fetchPublicAlert).mockResolvedValue({
      alert: {
        ...oneWarning,
        info: [
          { ...first, expires: at(600), severity: "Minor" },
          {
            ...second,
            effective: at(60),
            expires: at(600),
            severity: "Extreme",
          },
        ],
      } as CapAlertPublicView,
      status: "ok",
    });
    render(
      <>
        <KeepCurrent alerts={read(warning("a", 600))} readAt={START} />
        {await LinkedAlert({ identifier: "a" })}
      </>
    );
    const title = () =>
      document.querySelector("aside .font-bold.text-gm-heading");
    await pass(59);
    expect(title()).toHaveTextContent("Strong wind in Grenada");
    await pass(1);
    expect(title()).toHaveTextContent("Strong wind in Carriacou");
  });

  it("drops a part that ended while the page was still being made", async () => {
    vi.mocked(fetchPublicAlert).mockResolvedValue({
      alert: oneWarning,
      status: "ok",
    });
    vi.mocked(fetchEventIcons).mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5000));
      return null;
    });
    vi.setSystemTime(START + 58_000);
    const making = WarningPage({
      params: Promise.resolve({ identifier: "a" }),
      searchParams: Promise.resolve({}),
    });
    // The text is made while the icons load, around the end of the first part.
    await pass(5);
    render(
      <>
        <KeepCurrent alerts={read(warning("a", 60))} readAt={Date.now()} />
        {await making}
      </>
    );
    await pass(31);
    expect(text()).not.toContain("wind in Grenada");
    expect(text()).toContain("Strong wind in Carriacou");
  });
});
