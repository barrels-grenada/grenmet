// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/alerts/version/route";
import {
  fetchActiveAlerts,
  fetchPastAlertsResult,
  fetchPublicAlert,
} from "@/lib/cap";
import { fetchHomeContent } from "@/lib/cms";
import {
  fetchPublicForecast,
  fetchPublishedProducts,
  fetchSectorOutlook,
} from "@/lib/products";

vi.mock("@/lib/env", async (importOriginal) => {
  const { env } = await importOriginal<typeof import("@/lib/env")>();
  return { env: { ...env, CMS_API_URL: "http://cms.example.test" } };
});

const SOURCE = /(?<!\.test)\.tsx?$/u;
const KNOWS_THE_VISITOR =
  /next\/headers|cookies\(|headers\(\)|authorization|access_?token|getSession/iu;
const SRC = path.resolve(import.meta.dirname, "..");
const files = readdirSync(SRC, { recursive: true, encoding: "utf8" })
  .filter((file) => SOURCE.test(file))
  .map((file) => ({ file, text: readFileSync(path.join(SRC, file), "utf8") }));

function warnings(identifiers: string[]) {
  return {
    activeCount: identifiers.length,
    as_of: "2027-02-02T12:00:00Z",
    groups: [
      {
        alerts: identifiers.map((identifier) => ({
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
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("answers that visitors share", () => {
  it("come only from modules that never see who asks", () => {
    const sharing = files.filter(
      ({ file, text }) =>
        text.includes("sharedRead(") && !file.endsWith("shared-read.ts")
    );
    expect(sharing.map(({ file }) => file).sort()).toEqual([
      "lib/products.ts",
      "lib/satellite.ts",
    ]);
    for (const { file, text } of sharing) {
      expect(text, file).not.toMatch(KNOWS_THE_VISITOR);
    }
  });

  it("send no cookie or token to the API", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      Response.json(warnings(["a"]))
    );
    vi.stubGlobal("fetch", fetchMock);
    await fetchActiveAlerts();
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toBeUndefined();
  });

  it("never hold a warning or an alert that is over", async () => {
    let body: unknown = warnings(["a"]);
    const fetchMock = vi.fn(() => Promise.resolve(Response.json(body)));
    vi.stubGlobal("fetch", fetchMock);
    const count = async () => {
      const result = await fetchActiveAlerts();
      return result.status === "ok" ? result.activeCount : result.status;
    };
    expect(await count()).toBe(1);
    body = warnings([]);
    expect(await count()).toBe(0);

    // Each visitor's page asks again, also in the same moment.
    for (const read of [
      () => fetchPublicAlert("a"),
      fetchPastAlertsResult,
      fetchPublishedProducts,
      fetchSectorOutlook,
      fetchPublicForecast,
      fetchHomeContent,
    ]) {
      fetchMock.mockClear();
      await read();
      await read();
      expect(fetchMock).toHaveBeenCalledTimes(2);
    }
  });
});

describe("the forecaster's note", () => {
  const part = { items: [], status: "ok" };
  const home = (note: unknown) => ({
    deskUpdates: part,
    discover: { status: "unavailable" },
    livePosts: part,
    questions: part,
    settings: { discoverCards: [], hiddenSections: [] },
    stories: part,
    weatherNow: { items: { note }, status: "ok" },
  });

  it("is gone from the first page opened after its end", async () => {
    let note: unknown = {
      alertUrl: "https://weather.barrels.gd/alerts/a",
      expiresAt: "2027-02-02T12:00:01Z",
      postedAt: "2027-02-02T11:00:00Z",
      text: "A wind warning is in effect.",
    };
    vi.stubGlobal("fetch", async () => Response.json(home(note)));
    expect((await fetchHomeContent()).weatherNow?.note?.text).toContain(
      "wind warning"
    );
    note = null;
    expect((await fetchHomeContent()).weatherNow).toEqual({ note: null });
  });
});

describe("GET /api/alerts/version", () => {
  const version = async () => {
    const response = await GET();
    expect(response.headers.get("cache-control")).toBe("no-store");
    const { version: text } = (await response.json()) as {
      version: string | null;
    };
    return { status: response.status, text };
  };

  it("changes with the warnings and says when they can't be read", async () => {
    vi.useFakeTimers({ now: Date.parse("2027-02-02T12:00:00Z") });
    const seen = new Set<string>();
    for (const present of [["a"], ["a", "b"], []]) {
      vi.stubGlobal("fetch", async () => Response.json(warnings(present)));
      const { status, text } = await version();
      expect(status).toBe(200);
      expect(text).toBeTypeOf("string");
      seen.add(String(text));
      vi.advanceTimersByTime(8000);
    }
    expect(seen.size).toBe(3);
    vi.advanceTimersByTime(8000);
    vi.stubGlobal("fetch", async () => new Response(null, { status: 503 }));
    expect(await version()).toEqual({ status: 503, text: null });
  });
});
