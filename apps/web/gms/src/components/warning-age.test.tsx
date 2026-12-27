import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/alerts/version/route";
import { KeepCurrent, ReadOften } from "@/components/keep-current";
import {
  fetchActiveAlerts,
  fetchPastAlertsResult,
  fetchPublicAlert,
} from "@/lib/cap";
import type { AlertsResult } from "@/lib/cap-alerts";
import { toWarningDetail } from "@/lib/warning-detail";

/**
 * The times that docs/operations/cloudflare-storm-cache.md promises for the weather
 * site, played through with its real reads and its real open page. Only the API is
 * played: it keeps each answer for five seconds and drops it when a warning is
 * published, changed or cancelled. An end by time drops nothing, and dropping can fail.
 */
const API_KEEPS_S = 5;
/** From the reading of the page alone, when the API drops its copies. */
const OPEN_PAGE_S = 30;
/**
 * The release before: a weather page read itself every 30 seconds, and the API kept the
 * summary for 30 more, unless it was dropped. No page may show a warning for longer.
 */
const BEFORE_S = { dropped: 30, kept: 60 };

const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/lib/env", () => ({ env: { CAP_API_URL: "http://api.test" } }));

const START = Date.parse("2027-02-02T12:00:00Z");
const seconds = () => (Date.now() - START) / 1000;
const at = (second: number) => new Date(START + second * 1000).toISOString();

interface Part {
  area: string;
  from: number;
  to: number;
}
/** One warning: when it was published, and when it was cancelled or replaced. */
interface Warning {
  cancelled?: number;
  id: string;
  parts: Part[];
  published: number;
  replaced?: { at: number; by: string };
}
const LONG = 86_400;
const whole = (from = -LONG, to = LONG): Part[] => [
  { area: "Grenada", from, to },
];

function detail(warning: Warning, second: number) {
  const cancelled =
    warning.cancelled !== undefined && warning.cancelled <= second;
  const replaced = warning.replaced && warning.replaced.at <= second;
  return {
    cancellation_reason: null,
    created_at: at(-LONG),
    expired_at: cancelled ? at(warning.cancelled ?? 0) : null,
    id: "7d517fe0-a25b-4f12-a2b4-eaaed8116010",
    identifier: warning.id,
    info: warning.parts.map((part, index) => ({
      areas: [
        {
          area_desc: part.area,
          geocodes: [],
          id: "7d517fe0-a25b-4f12-a2b4-eaaed8116011",
          sequence: 0,
        },
      ],
      certainty: "Likely",
      description: `Wind in ${part.area}`,
      effective: at(part.from),
      event: "Wind",
      expires: at(part.to),
      headline: `Wind in ${part.area}`,
      id: `7d517fe0-a25b-4f12-a2b4-eaaed811602${index}`,
      instruction: `Stay inside in ${part.area}`,
      language: "en",
      sequence: index,
      severity: "Severe",
      urgency: "Expected",
    })),
    lifecycle_state: cancelled ? "CANCELLED" : "PUBLISHED",
    msg_type: "Alert",
    replaced_by_identifier: replaced ? (warning.replaced?.by ?? null) : null,
    scope: "Public",
    sender: "gms@example.test",
    sent: at(warning.published),
    status: "Actual",
    updated_at: at(warning.published),
  };
}

function inEffect(warning: Warning, second: number): Part | undefined {
  const over = Math.min(
    warning.cancelled ?? LONG,
    warning.replaced?.at ?? LONG
  );
  return warning.published <= second && second < over
    ? warning.parts.find(({ from, to }) => from <= second && second < to)
    : undefined;
}

/** What the API answers at a moment, without any copy. */
function answer(path: string, all: Warning[], second: number): unknown {
  if (path.endsWith("/warnings")) {
    const alerts = all.flatMap((warning) => {
      const part = inEffect(warning, second);
      return part
        ? {
            areas: [part.area],
            event: "Wind",
            expires: at(part.to),
            headline: `Wind in ${part.area}`,
            identifier: warning.id,
            severity: "Severe",
            status: "Actual",
          }
        : [];
    });
    return {
      activeCount: alerts.length,
      as_of: at(second),
      groups: [{ alerts, name: "Wind" }],
      later: [],
    };
  }
  if (path.endsWith("/past")) {
    const data = all
      .filter(({ cancelled }) => cancelled !== undefined && cancelled <= second)
      .map((warning) => detail(warning, second));
    return { count: data.length, data };
  }
  const known = all.find(({ id }) => path.endsWith(`/alerts/${id}`));
  return known && known.published <= second ? detail(known, second) : null;
}

const respond = (body: unknown) =>
  body === null ? new Response("", { status: 404 }) : Response.json(body);

/** The API with its own copies, and the route that an open page asks. */
function playApi(all: Warning[], dropsCopies: boolean) {
  const copies = new Map<string, { at: number; body: unknown }>();
  const drops = all.flatMap(({ cancelled, published, replaced }) =>
    [cancelled, published, replaced?.at].filter((time) => time !== undefined)
  );
  vi.stubGlobal("fetch", (url: string) => {
    if (url === "/api/alerts/version") return GET();
    const now = seconds();
    const kept = copies.get(url);
    const dropped =
      dropsCopies &&
      drops.some((time) => kept && kept.at < time && time <= now);
    if (kept && !dropped && now - kept.at < API_KEEPS_S)
      return Promise.resolve(respond(kept.body));
    const body = answer(url, all, now);
    copies.set(url, { at: now, body });
    return Promise.resolve(respond(body));
  });
}

type Answers = Awaited<ReturnType<typeof read>>;
async function read() {
  const [alerts, past, a, b] = await Promise.all([
    fetchActiveAlerts(),
    fetchPastAlertsResult(),
    fetchPublicAlert("a"),
    fetchPublicAlert("b"),
  ]);
  return { a, alerts, b, past };
}

function summary(alerts: AlertsResult): string {
  return alerts.status === "ok"
    ? alerts.groups
        .flatMap((group) =>
          group.alerts.map(({ headline, identifier }) => identifier + headline)
        )
        .join()
    : alerts.status;
}

/** What a reader sees of each: the page of a warning names all parts not yet over. */
function told({ a, alerts, b, past }: Answers, now = new Date()) {
  const page = (result: typeof a) => {
    if (result.status !== "ok") return result.status;
    const text = toWarningDetail(result.alert, now);
    return [
      result.alert.replaced_by_identifier ?? "",
      text?.ended ?? "in effect",
      text?.headline,
      ...(text?.others.map(({ headline }) => headline) ?? []),
    ].join("|");
  };
  return {
    a: page(a),
    b: page(b),
    masthead: summary(alerts),
    past:
      past.status === "ok"
        ? past.alerts.map(({ identifier }) => identifier).join()
        : past.status,
  };
}
type Told = ReturnType<typeof told>;

/** The same without any copy, for every second from the first to the last. */
async function truths(all: Warning[], from: number, to: number) {
  vi.stubGlobal("fetch", (url: string) =>
    Promise.resolve(respond(answer(url, all, seconds())))
  );
  const known = new Map<number, Told>();
  for (let second = from; second <= to; second += 1) {
    vi.setSystemTime(START + second * 1000);
    known.set(second, told(await read()));
  }
  vi.setSystemTime(START);
  return known;
}

/** The parts of a page that were true at no moment of the last seconds. */
function tooOld(
  shown: Partial<Told>,
  known: Map<number, Told>,
  limit: number
): string[] {
  const now = seconds();
  const recent = [...known].filter(
    ([second]) => second >= now - limit && second <= now
  );
  return (Object.keys(shown) as (keyof Told)[]).filter(
    (part) => !recent.some(([, truth]) => truth[part] === shown[part])
  );
}

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  refresh.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const LAST_S = 150;
/** Changed or cancelled by the forecaster: the API drops its copies. */
const DECIDED: [string, Warning[]][] = [
  ["new", [{ id: "a", parts: whole(), published: 20 }]],
  [
    "changed",
    [
      {
        id: "a",
        parts: whole(),
        published: -100,
        replaced: { at: 20, by: "b" },
      },
      { id: "b", parts: whole(), published: 20 },
    ],
  ],
  ["cancelled", [{ cancelled: 20, id: "a", parts: whole(), published: -100 }]],
  ...[1, 4, 9, 14, 20].map((gap): [string, Warning[]] => [
    `new and cancelled ${gap} s later`,
    [{ cancelled: 20 + gap, id: "a", parts: whole(), published: 20 }],
  ]),
  ...[2, 7, 12].map((gap): [string, Warning[]] => [
    `new, changed and cancelled, ${gap} s apart`,
    [
      {
        id: "a",
        parts: whole(),
        published: 20,
        replaced: { at: 20 + gap, by: "b" },
      },
      {
        cancelled: 20 + 2 * gap,
        id: "b",
        parts: whole(),
        published: 20 + gap,
      },
    ],
  ]),
];
/** By its own time: nothing drops a copy. */
const BY_TIME: [string, Warning[]][] = [
  ["over", [{ id: "a", parts: whole(-100, 20), published: -100 }]],
  ["starting", [{ id: "a", parts: whole(20, LONG), published: -100 }]],
  [
    "over in one of its areas, which the masthead doesn't name",
    [
      {
        id: "a",
        parts: [
          { area: "Grenada", from: -100, to: LONG },
          { area: "Carriacou", from: -100, to: 20 },
        ],
        published: -100,
      },
    ],
  ],
  [
    "going on with its next part",
    [
      {
        id: "a",
        parts: [
          { area: "Grenada", from: -100, to: 20 },
          { area: "Carriacou", from: 20, to: LONG },
        ],
        published: -100,
      },
    ],
  ],
];

const CASES: [string, Warning[], { before: number; dropsCopies: boolean }][] = [
  ...DECIDED.map(([name, all]): (typeof CASES)[number] => [
    name,
    all,
    { before: BEFORE_S.dropped, dropsCopies: true },
  ]),
  ...DECIDED.map(([name, all]): (typeof CASES)[number] => [
    `${name}, when dropping the copies fails`,
    all,
    { before: BEFORE_S.kept, dropsCopies: false },
  ]),
  ...BY_TIME.map(([name, all]): (typeof CASES)[number] => [
    name,
    all,
    { before: BEFORE_S.kept, dropsCopies: true },
  ]),
];
const copiesCount = (all: Warning[], dropsCopies: boolean) =>
  !dropsCopies || BY_TIME.some(([, known]) => known === all);

describe("the age of a warning on the weather site", () => {
  it.each(CASES)(
    "a page that is opened: %s",
    async (_name, all, { dropsCopies }) => {
      const known = await truths(all, -API_KEEPS_S, LAST_S);
      const limit = copiesCount(all, dropsCopies) ? API_KEEPS_S : 0;
      playApi(all, dropsCopies);
      for (let second = 0; second < LAST_S; second += 1) {
        // A visitor every second, so the API always has a copy.
        expect(
          tooOld(told(await read()), known, limit),
          `second ${second}`
        ).toEqual([]);
        await vi.advanceTimersByTimeAsync(1000);
      }
    }
  );

  it.each(CASES)(
    "a page that is open: %s",
    async (_name, all, { before, dropsCopies }) => {
      const known = await truths(all, -before, LAST_S);
      const limit =
        OPEN_PAGE_S + (copiesCount(all, dropsCopies) ? API_KEEPS_S : 0);
      expect(limit).toBeLessThanOrEqual(before);
      // The waits are random: the shortest, the longest, and both in turn.
      for (const waits of [[0], [1], [0, 1], [1, 0, 0]]) {
        let turn = 0;
        vi.spyOn(Math, "random").mockImplementation(() => {
          turn += 1;
          return waits[turn % waits.length] ?? 0;
        });
        for (let opened = 0; opened < 44; opened += 2) {
          vi.setSystemTime(START);
          playApi(all, dropsCopies);
          await pass(Math.max(0, opened - 3) * 1000);
          await read();
          await pass(Math.min(3, opened) * 1000);

          // A page is drawn once: the time that it knows is that of its reading.
          let now = await read();
          let shown = told(now);
          const open = () => (
            <>
              <KeepCurrent alerts={now.alerts} readAt={Date.now()} />
              <ReadOften />
            </>
          );
          const view = render(open());
          refresh.mockImplementation(async () => {
            now = await read();
            shown = told(now);
            view.rerender(open());
          });
          while (seconds() < LAST_S - 1) {
            await pass(1000);
            expect(
              tooOld(shown, known, limit),
              `opened at ${opened}, now ${seconds()}`
            ).toEqual([]);
          }
          view.unmount();
        }
      }
    }
  );

  it.each(CASES)(
    "the masthead of any other open page: %s",
    async (_name, all, { dropsCopies }) => {
      const known = await truths(all, -30, LAST_S);
      const limit = 15 + (copiesCount(all, dropsCopies) ? API_KEEPS_S : 0);
      for (let opened = 0; opened < 44; opened += 4) {
        vi.setSystemTime(START);
        playApi(all, dropsCopies);
        await pass(opened * 1000);
        let alerts = await fetchActiveAlerts();
        const view = render(
          <KeepCurrent alerts={alerts} readAt={Date.now()} />
        );
        refresh.mockImplementation(async () => {
          alerts = await fetchActiveAlerts();
          view.rerender(<KeepCurrent alerts={alerts} readAt={Date.now()} />);
        });
        while (seconds() < LAST_S - 1) {
          await pass(1000);
          expect(
            tooOld({ masthead: summary(alerts) }, known, limit),
            `opened at ${opened}, now ${seconds()}`
          ).toEqual([]);
        }
        view.unmount();
      }
    }
  );
});
