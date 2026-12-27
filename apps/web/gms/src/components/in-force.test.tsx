import type { CapAlertPublicView } from "@barrelsgd/api-client";
import { act, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WarningPage from "@/app/(pages)/alerts/[identifier]/page";
import { Header } from "@/components/header";
import { WarningTakeover } from "@/components/home/warning-takeover";
import { KeepCurrent } from "@/components/keep-current";
import { LinkedAlert } from "@/components/linked-alert";
import { AlertGroups } from "@/components/pages/alert-groups";
import { WarningStatusBand } from "@/components/pages/warning-status-band";
import { fetchPublicAlert } from "@/lib/cap";
import type { AlertsResult } from "@/lib/cap-alerts";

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
vi.mock("@/lib/event-icons", () => ({ fetchEventIcons: async () => null }));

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

  it("judges nothing by itself while the site answers", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ version: "other" }));
    openPage(read(warning("a", 60)));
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
});
