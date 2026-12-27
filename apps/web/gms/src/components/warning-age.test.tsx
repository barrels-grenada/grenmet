import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/alerts/version/route";
import { KeepCurrent } from "@/components/keep-current";
import {
  fetchActiveAlerts,
  fetchPastAlertsResult,
  fetchPublicAlert,
} from "@/lib/cap";
import type { AlertsResult } from "@/lib/cap-alerts";
import { sharedAnswers } from "@/lib/shared-answers";

/**
 * The times that docs/operations/cloudflare-storm-cache.md promises, played through with
 * the real reads, the real shared copies and the real open page. Only the API is played:
 * it knows one warning, keeps each answer for five seconds and drops it at a change, or
 * keeps it when dropping fails.
 */
const OPENED_SHOWS_WITHIN_S = 15;
const OPEN_PAGE_SHOWS_WITHIN_S = 35;
/** A warning that came and went between two questions, in the list of past ones. */
const OPEN_PAGE_LISTS_PAST_WITHIN_S = 165;

const { refresh, page } = vi.hoisted(() => ({
  page: { path: "/alerts/a" },
  refresh: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => page.path,
  useRouter: () => ({ refresh }),
}));
vi.mock("@/lib/env", () => ({ env: { CAP_API_URL: "http://api.test" } }));

const START = Date.parse("2027-02-02T12:00:00Z");
/** Nothing yet, "a", the update "b" that replaces it, or nothing any more. */
type Phase = "none" | "new" | "changed" | "cancelled";
interface Change {
  at: number;
  to: Phase;
}
const seconds = () => (Date.now() - START) / 1000;

function phaseAt(changes: Change[], second: number): Phase {
  return changes.findLast(({ at }) => at <= second)?.to ?? "none";
}
const inEffect: Record<Phase, string[]> = {
  cancelled: [],
  changed: ["b"],
  new: ["a"],
  none: [],
};
const PAST: Record<Phase, string[]> = {
  cancelled: ["b"],
  changed: [],
  new: [],
  none: [],
};

function detail(identifier: string, phase: Phase) {
  const cancelled = phase === "cancelled" && identifier === "b";
  return {
    created_at: "2027-02-02T10:00:00Z",
    id: "7d517fe0-a25b-4f12-a2b4-eaaed8116010",
    identifier,
    info: [],
    lifecycle_state: cancelled ? "CANCELLED" : "PUBLISHED",
    msg_type: "Alert",
    replaced_by_identifier:
      identifier === "a" && (phase === "changed" || phase === "cancelled")
        ? "b"
        : null,
    scope: "Public",
    sender: "gms@example.test",
    sent: "2027-02-02T11:00:00Z",
    status: "Actual",
    updated_at: "2027-02-02T11:00:00Z",
  };
}

function answer(path: string, phase: Phase): unknown {
  if (path.endsWith("/warnings"))
    return {
      activeCount: inEffect[phase].length,
      as_of: "2027-02-02T12:00:00Z",
      groups: [
        {
          alerts: inEffect[phase].map((identifier) => ({
            areas: ["Carriacou"],
            event: "Wind",
            expires: "2027-02-02T18:00:00Z",
            headline: "Strong wind",
            identifier,
            severity: "Severe",
            status: "Actual",
          })),
          name: "Wind",
        },
      ],
      later: [],
    };
  if (path.endsWith("/past"))
    return {
      count: PAST[phase].length,
      data: PAST[phase].map((identifier) => detail(identifier, phase)),
    };
  const identifier = path.split("/").at(-1) ?? "";
  const unknown = phase === "none" || (identifier === "b" && phase === "new");
  return unknown ? null : detail(identifier, phase);
}

/** The API with its own copies, and the route that an open page asks. */
function playApi(changes: Change[], dropsCopies: boolean) {
  const copies = new Map<string, { at: number; body: unknown }>();
  vi.stubGlobal("fetch", (url: string) => {
    if (url === "/api/alerts/version") return GET();
    const now = seconds();
    const last = changes.findLast(({ at }) => at <= now)?.at ?? -1;
    const kept = copies.get(url);
    const usable =
      kept && now - kept.at < 5 && !(dropsCopies && kept.at < last);
    const body = usable ? kept.body : answer(url, phaseAt(changes, now));
    if (!usable) copies.set(url, { at: now, body });
    return Promise.resolve(
      body === null ? new Response("", { status: 404 }) : Response.json(body)
    );
  });
}

/** What a reader sees: the summary, the page of "a" and of "b", the past ones. */
async function readPage() {
  const [alerts, past, a, b] = await Promise.all([
    fetchActiveAlerts(),
    fetchPastAlertsResult(),
    fetchPublicAlert("a"),
    fetchPublicAlert("b"),
  ]);
  const one = (result: typeof a) =>
    result.status === "ok"
      ? `${result.alert.lifecycle_state} ${result.alert.replaced_by_identifier ?? ""}`
      : result.status;
  return {
    alerts,
    parts: {
      a: one(a),
      active: named(alerts),
      b: one(b),
      past:
        past.status === "ok"
          ? past.alerts.map(({ identifier }) => identifier).join()
          : past.status,
    },
  };
}
function named(alerts: AlertsResult): string {
  return alerts.status === "ok"
    ? alerts.groups
        .flatMap((group) => group.alerts.map(({ identifier }) => identifier))
        .join()
    : alerts.status;
}
type Parts = Awaited<ReturnType<typeof readPage>>["parts"];

function truth(phase: Phase): Parts {
  const one = (identifier: string) => {
    const body = answer(`/alerts/${identifier}`, phase) as ReturnType<
      typeof detail
    > | null;
    return body
      ? `${body.lifecycle_state} ${body.replaced_by_identifier ?? ""}`
      : "not-found";
  };
  return {
    a: one("a"),
    active: inEffect[phase].join(),
    b: one("b"),
    past: PAST[phase].join(),
  };
}

/** The parts that were true at no moment of the last seconds. */
function neverTrue<T extends object>(
  shown: T,
  {
    changes,
    limit,
    of,
  }: { changes: Change[]; limit: number; of: (parts: Parts) => T }
): string[] {
  const now = seconds();
  const truths = [
    phaseAt(changes, now - limit),
    ...changes
      .filter(({ at }) => at > now - limit && at <= now)
      .map(({ to }) => to),
  ].map((phase) => of(truth(phase)));
  return (Object.keys(shown) as (keyof T & string)[]).filter(
    (part) => !truths.some((known) => known[part] === shown[part])
  );
}

/** What a page says is in effect. "Not found", "replaced" and "cancelled" are all: not. */
function inEffectOnly({ a, active, b }: Parts): Omit<Parts, "past"> {
  const state = (one: string) =>
    one.trim() === "PUBLISHED" ? "in effect" : "not in effect";
  return { a: state(a), active, b: state(b) };
}

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  sharedAnswers.clear();
  refresh.mockReset();
  page.path = "/alerts/a";
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** New, changed and cancelled, slowly one after the other and within a few seconds. */
const HISTORIES: [string, Change[]][] = [
  ["new", [{ at: 20, to: "new" }]],
  [
    "changed",
    [
      { at: -90, to: "new" },
      { at: 20, to: "changed" },
    ],
  ],
  [
    "cancelled",
    [
      { at: -90, to: "changed" },
      { at: 20, to: "cancelled" },
    ],
  ],
  ...[2, 6, 11, 16].map((gap): [string, Change[]] => [
    `new and cancelled ${gap} s later`,
    [
      { at: 20, to: "changed" },
      { at: 20 + gap, to: "cancelled" },
    ],
  ]),
  ...[2, 6, 11].map((gap): [string, Change[]] => [
    `new, changed and cancelled, ${gap} s apart`,
    [
      { at: 20, to: "new" },
      { at: 20 + gap, to: "changed" },
      { at: 20 + 2 * gap, to: "cancelled" },
    ],
  ]),
];

describe.each([
  ["the API drops its copies", true],
  ["dropping its copies fails", false],
])("the age of a warning when %s", (_, dropsCopies) => {
  it.each(HISTORIES)(
    "a page that is opened tells what is %s within 15 seconds",
    async (_name, changes) => {
      playApi(changes, dropsCopies);
      for (let second = 0; second < 70; second += 1) {
        // Another visitor every second, so there is always a copy to share.
        const { parts } = await readPage();
        expect(
          neverTrue(parts, {
            changes,
            limit: OPENED_SHOWS_WITHIN_S,
            of: (known) => known,
          }),
          `second ${second}`
        ).toEqual([]);
        await vi.advanceTimersByTimeAsync(1000);
      }
    }
  );

  it.each(HISTORIES)(
    "a page that is open tells what is %s within 35 seconds",
    async (_name, changes) => {
      for (const slow of [0, 1]) {
        vi.spyOn(Math, "random").mockReturnValue(slow);
        for (let opened = 0; opened < 44; opened += 2) {
          vi.setSystemTime(START);
          sharedAnswers.clear();
          playApi(changes, dropsCopies);
          // Others read just before, so the page opens on copies of every age.
          await pass(Math.max(0, opened - (opened % 8)) * 1000);
          await fetchActiveAlerts();
          await fetchPastAlertsResult();
          await pass((opened % 8) * 1000);

          let now = await readPage();
          const view = render(<KeepCurrent alerts={now.alerts} />);
          refresh.mockImplementation(async () => {
            now = await readPage();
            view.rerender(<KeepCurrent alerts={now.alerts} />);
          });
          for (let second = 0; second < 90; second += 1) {
            await pass(1000);
            expect(
              neverTrue(inEffectOnly(now.parts), {
                changes,
                limit: OPEN_PAGE_SHOWS_WITHIN_S,
                of: inEffectOnly,
              }),
              `opened at ${opened}, ${second} s later`
            ).toEqual([]);
          }
          await pass(OPEN_PAGE_LISTS_PAST_WITHIN_S * 1000);
          expect(now.parts).toEqual(truth(changes.at(-1)?.to ?? "none"));
          view.unmount();
        }
      }
    }
  );
});
