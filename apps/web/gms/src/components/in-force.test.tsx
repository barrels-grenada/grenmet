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
import { fetchActiveAlerts, fetchPublicAlert } from "@/lib/cap";
import type { AlertsResult } from "@/lib/cap-alerts";
import { warningVersion } from "@/lib/cap-alerts";
import { fetchEventIcons } from "@/lib/event-icons";
import type { GreenAlerts } from "@/lib/green-alerts";
import { MOST_PREPARED } from "@/lib/warning-detail";

/**
 * A page that gets no answer keeps its last warnings under a notice. A list has one part
 * of each warning, so past its end the page calls the warning neither in force nor ended,
 * and nothing says all clear.
 */
vi.mock("next/navigation", () => ({
  notFound: vi.fn(),
  redirect: vi.fn(),
  usePathname: () => "/",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/components/theme-toggle", () => ({ ThemeToggle: () => null }));
vi.mock("@/lib/env", () => ({ env: { CAP_API_URL: "http://api.test" } }));
vi.mock("@/lib/cap", async (original) => ({
  ...(await original<typeof import("@/lib/cap")>()),
  fetchPublicAlert: vi.fn(),
}));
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
const OTHER_CARD = /Strong wind b/u;
const ENDED = /\bended\b/iu;
const STATUS_WITH_NUMBER = /\d active/u;
const ORANGE_STATUS = /Be prepared · \d active/u;
const UNAVAILABLE_RIBBON = /^Alerts unavailable.*View alerts$/u;
const CURRENT_LABELS = /^In effect( now)?$/u;
const MAY_GO_ON = "May still be in effect";
const CANT_TELL = "This page can't tell what is in effect now.";
const END_PASSED =
  "This end has passed. Other areas may still be under this warning.";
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
    expect(text()).not.toContain(END_PASSED);

    await pass(1);
    expect(text()).not.toMatch(IN_FORCE);
    expect(text()).not.toMatch(ALL_CLEAR);
    expect(screen.getAllByText("Alerts unavailable").length).toBeGreaterThan(0);
    // Its card stays, marked: the reader can still see what it was.
    const card = screen.getByRole("link", { name: CARD });
    expect(within(card).getByText(MAY_GO_ON)).toBeInTheDocument();
    expect(card).toHaveTextContent(END_PASSED);
    expect(text()).not.toMatch(ENDED);
    const lastRead = screen.getByRole("region", { name: "Last read warnings" });
    expect(lastRead).toHaveTextContent("Strong wind a");
    expect(lastRead).toHaveTextContent(END_PASSED);
  });

  it("never falls to a lower warning when the part shown of a red one is over", async () => {
    // "a" also holds in another area for an hour; the list gives only the part shown.
    openPage(read(warning("a", 60), warning("b", 600, "Severe")));
    expect(screen.getAllByText("Take action now · 2 active").length).toBe(4);
    await pass(60);
    expect(text()).not.toMatch(STATUS_WITH_NUMBER);
    // Once for each place that said "Take action now", and the band.
    expect(screen.getAllByText("Alerts unavailable")).toHaveLength(4);
    expect(screen.getAllByText(MAY_GO_ON)).toHaveLength(1);
    expect(text()).not.toMatch(ENDED);
    // The other one keeps its own level in the list.
    const other = screen.getByRole("link", { name: OTHER_CARD });
    expect(other).toHaveTextContent("Be prepared");
    expect(other).not.toHaveTextContent(END_PASSED);
  });

  it("keeps the level, without a number, while one as severe is in effect", async () => {
    openPage(read(warning("a", 60), warning("b", 600)));
    await pass(60);
    expect(text()).not.toMatch(STATUS_WITH_NUMBER);
    expect(screen.queryByText("Alerts unavailable")).toBeNull();
    const top = screen.getByRole("region", { name: "Wind b" });
    // The box at the top goes on with both: "a" may still hold in another area.
    expect(top).toHaveTextContent("Strong wind b");
    expect(top).toHaveTextContent("Strong wind a");
    expect(within(top).getAllByText(END_PASSED)).toHaveLength(1);
  });

  it("gives no number of red warnings once one of them may be over", async () => {
    openPage(read(warning("a", 60), warning("b", 600), warning("c", 600)));
    await pass(59);
    expect(screen.getByText("3 warnings need action now")).toBeInTheDocument();
    await pass(1);
    const top = screen.getByRole("region", {
      name: "Warnings need action now",
    });
    expect(within(top).getAllByRole("link")).toHaveLength(3);
  });

  it("does not call a real warning over, or a drill, beside each other", async () => {
    const drill = { ...warning("d", 30), status: "Exercise" };
    const both = { ...read(warning("a", 60), drill), activeCount: 1 };
    openPage(both as AlertsResult, <ExerciseBanner result={both as never} />);
    await pass(59);
    expect(text()).toContain("A real warning is in effect.");
    await pass(1);
    expect(text()).toContain("A real warning may still be in effect.");
    expect(text()).not.toMatch(ENDED);
    expect(text()).toContain("Exercise: not a live warning");
  });

  it("follows the site's clock, not a phone's that is wrong", async () => {
    vi.setSystemTime(START + 3_600_000);
    openPage(read(warning("a", 60)));
    await pass(59);
    expect(text()).not.toContain(END_PASSED);
    expect(screen.getAllByRole("status")[0]).toHaveTextContent(
      "Last update: Today at 8:00 a.m."
    );
    await pass(1);
    expect(text()).toContain(END_PASSED);
  });

  it("puts the notice before everything that shows a warning", async () => {
    const { container } = openPage(read(warning("a", 600)));
    await pass(30);
    const notice = container.querySelector("#stopped-updating");
    expect(container.firstElementChild).toBe(notice);
    expect(notice).toHaveTextContent("Last update: Today at 8:00 a.m.");
    expect(notice).toHaveTextContent("Warnings may have changed");
  });

  it("moves a name in the sentence about others once its end has passed", async () => {
    openPage(
      read(warning("a", 60), warning("b", 600)),
      <AlertGroups
        only={["Marine / Small Craft"]}
        result={read(warning("a", 60), warning("b", 600))}
      />
    );
    expect(text()).toContain("Other warnings in effect: Wind a, Wind b.");
    await pass(60);
    expect(text()).toContain(
      "Other warnings in effect: Wind b. May still be in effect: Wind a."
    );
    await pass(540);
    expect(text()).not.toContain("Other warnings in effect");
    expect(text()).toContain("May still be in effect: Wind a, Wind b.");
  });

  it.each([
    ["the clock is set two hours forward", 31],
    ["the phone slept past the end", 0],
  ])("takes no warning away when %s", async (_name, before) => {
    const all = read(warning("a", 600), warning("b", 9000, "Severe"));
    openPage(all, <AlertGroups only={["Marine / Small Craft"]} result={all} />);
    await pass(before);
    // The steady clock stands still while a phone sleeps.
    vi.setSystemTime(Date.now() + 7_200_000);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(text()).toContain("This page has stopped updating.");
    // Still red everywhere, without a number that the page can't know.
    expect(screen.getAllByText("Take action now").length).toBeGreaterThan(3);
    expect(text()).not.toMatch(STATUS_WITH_NUMBER);
    expect(screen.queryByText("Alerts unavailable")).toBeNull();
    const top = screen.getByRole("region", { name: "Wind a" });
    expect(top).toHaveTextContent(CANT_TELL);
    const card = within(top).getByRole("link");
    expect(card).toBeInTheDocument();
    const listed = screen.getByRole("link", { name: CARD });
    expect(listed).toHaveTextContent("Red · Take action now");
    expect(listed).toHaveTextContent(CANT_TELL);
    expect(text()).toContain("May still be in effect: Wind a.");
    expect(text()).not.toMatch(ENDED);
    expect(text()).not.toContain(END_PASSED);
    // Over by both clocks.
    await pass(600);
    expect(listed).toHaveTextContent(END_PASSED);
    expect(screen.getAllByText("Alerts unavailable").length).toBeGreaterThan(0);
  });

  const planned = (starts: number, ...now: ReturnType<typeof warning>[]) =>
    ({
      ...read(...now),
      later: [{ ...warning("p", 600), group: "Wind", starts: at(starts) }],
    }) as AlertsResult;

  it.each([
    { active: false, seconds: 121 },
    { active: true, seconds: 60 },
  ])(
    "shows unavailable when a hidden part could be worse (yellow active at load: $active)",
    async ({ active, seconds }) => {
      const orange = warning("a", 600, "Severe");
      const yellow = warning("b", 600, "Moderate");
      // CAP gives only the first future part. Red starts at 120 seconds in both cases.
      const feed = {
        activeCount: active ? 2 : 1,
        as_of: at(0),
        groups: [
          {
            alerts: active
              ? [orange, { ...yellow, expires: at(60) }]
              : [orange],
            name: "Wind",
          },
        ],
        later: [{ ...yellow, group: "Wind", starts: at(active ? 90 : 60) }],
      };
      vi.stubGlobal("fetch", async () => Response.json(feed));
      const alerts = await fetchActiveAlerts();
      expect(alerts.status).toBe("ok");
      vi.stubGlobal("fetch", () => Promise.reject(new TypeError("down")));
      openPage(alerts);
      await pass(59);
      expect(screen.queryAllByText(ORANGE_STATUS).length).toBeGreaterThan(0);
      await pass(seconds - 59);
      expect(
        screen.queryByRole("link", { name: UNAVAILABLE_RIBBON })
      ).toBeInTheDocument();
      expect(screen.queryAllByText(ORANGE_STATUS)).toHaveLength(0);
      expect(screen.getByRole("link", { name: CARD })).toBeInTheDocument();
      expect(
        screen.getAllByRole("link", { name: OTHER_CARD }).length
      ).toBeGreaterThan(0);
    }
  );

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
    // One more may be in effect: the level is known, the number is not.
    ["Extreme", "Take action now"],
  ])(
    "a planned red warning starts beside one that is %s",
    async (now, status) => {
      openPage(planned(60, warning("a", 600, now)));
      await pass(60);
      expect(screen.getAllByText(status).length).toBeGreaterThan(0);
      expect(text()).not.toMatch(STATUS_WITH_NUMBER);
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
    expect(text()).not.toContain(END_PASSED);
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

  // Each part has its own end and all start before: as many times as parts.
  it.each([
    ["above the limit", 21, true],
    ["just below the limit", 20, false],
  ])("a warning %s shows all its parts", async (_name, count, large) => {
    expect(count * count > MOST_PREPARED).toBe(large);
    const [part] = oneWarning.info ?? [];
    const info = Array.from({ length: count }, (_, i) => ({
      ...part,
      areas: [{ area_desc: `Area ${i}` }],
      expires: at(60 * (i + 1)),
      headline: `Strong wind in area ${i}`,
      id: `part-${i}`,
      sequence: i,
    }));
    vi.mocked(fetchPublicAlert).mockResolvedValue({
      alert: { ...oneWarning, info } as unknown as CapAlertPublicView,
      status: "ok",
    });
    const pages = [
      await WarningPage({
        params: Promise.resolve({ identifier: "a" }),
        searchParams: Promise.resolve({}),
      }),
      await LinkedAlert({ identifier: "a" }),
    ];
    for (const page of pages) {
      const { unmount } = render(
        <>
          <KeepCurrent alerts={read(warning("a", 60))} readAt={START} />
          {page}
        </>
      );
      const shown = () =>
        info.filter(({ headline }) =>
          new RegExp(`${headline}(?!\\d)`, "u").test(text())
        ).length;
      expect(shown()).toBe(count);
      await pass(59);
      expect(shown()).toBe(count);
      expect(text()).not.toContain(CANT_TELL);
      await pass(1);
      // Never hidden or shortened: only the line above it is new.
      expect(shown()).toBe(large ? count : count - 1);
      expect(text().includes(CANT_TELL)).toBe(large);
      unmount();
      vi.setSystemTime(START);
    }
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

  it("shows it on its own page and in a post past an end by the phone's clock", async () => {
    vi.mocked(fetchPublicAlert).mockResolvedValue({
      alert: {
        ...oneWarning,
        info: oneWarning.info?.map((part) => ({ ...part, effective: null })),
      },
      status: "ok",
    });
    const [page, linked] = [
      await WarningPage({
        params: Promise.resolve({ identifier: "a" }),
        searchParams: Promise.resolve({}),
      }),
      await LinkedAlert({ identifier: "a" }),
    ];
    render(
      <>
        <KeepCurrent alerts={read(warning("a", 60))} readAt={START} />
        {page}
        {linked}
      </>
    );
    await pass(31);
    expect(screen.getAllByText(CURRENT_LABELS)).toHaveLength(2);
    // Two hours forward: past the end of every part.
    vi.setSystemTime(Date.now() + 7_200_000);
    await pass(1);
    expect(text().split(CANT_TELL)).toHaveLength(3);
    // Below the title of the page, or it would split the header's band.
    const [note] = screen.getAllByText(CANT_TELL, { exact: false });
    const [title] = screen.getAllByRole("heading", { level: 1 });
    expect(title && note && title.compareDocumentPosition(note)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
    expect(screen.queryAllByText(CURRENT_LABELS)).toHaveLength(0);
    expect(text()).toContain("Strong wind in Grenada");
    expect(text()).toContain("Strong wind in Carriacou");
    expect(text()).toContain("What to do");
    expect(text()).toContain("Stay inside in Grenada");
    expect(text()).toContain("Orange · Be prepared");
    expect(text()).not.toMatch(ENDED);
    // The first part is over by both; the second still only by the phone's.
    await pass(28);
    expect(text()).not.toContain("wind in Grenada");
    expect(text()).toContain("Strong wind in Carriacou");
    expect(text()).toContain(CANT_TELL);
    expect(screen.queryAllByText(CURRENT_LABELS)).toHaveLength(0);
    expect(text()).not.toMatch(ENDED);
    await pass(60);
    expect(text()).toContain("Ended");
    expect(text()).not.toContain(CANT_TELL);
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
