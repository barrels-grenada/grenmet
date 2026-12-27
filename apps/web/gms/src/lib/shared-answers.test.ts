// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/alerts/version/route";
import { fetchActiveAlerts, fetchPublicAlert } from "@/lib/cap";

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

function oneWarning(lifecycle_state: string) {
  return {
    created_at: "2027-02-02T10:00:00Z",
    id: "7d517fe0-a25b-4f12-a2b4-eaaed8116010",
    identifier: "a",
    info: [],
    lifecycle_state,
    msg_type: "Alert",
    scope: "Public",
    sender: "gms@example.test",
    sent: "2027-02-02T11:00:00Z",
    status: "Actual",
    updated_at: "2027-02-02T11:00:00Z",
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
      "lib/cap.ts",
      "lib/cms.ts",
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

  it("show a new, changed or cancelled warning within the shared seconds", async () => {
    vi.useFakeTimers({ now: Date.parse("2027-02-02T12:00:00Z") });
    let present = ["a"];
    const fetchMock = vi.fn(async () => Response.json(warnings(present)));
    vi.stubGlobal("fetch", fetchMock);
    const shown = async () => {
      const result = await fetchActiveAlerts();
      return result.status === "ok"
        ? result.groups[0]?.alerts.map(({ identifier }) => identifier)
        : result.status;
    };
    expect(await shown()).toEqual(["a"]);
    for (const next of [["a", "b"], ["a", "b-update"], []]) {
      present = next;
      vi.advanceTimersByTime(8000);
      expect(await shown()).toEqual(next);
    }
  });

  it("never hold a cancelled warning beside a summary without it", async () => {
    vi.useFakeTimers({ now: Date.parse("2027-02-02T12:00:00Z") });
    let present = ["a"];
    vi.stubGlobal("fetch", (url: string) => {
      const state = present.length > 0 ? "PUBLISHED" : "CANCELLED";
      const body = url.endsWith("/warnings")
        ? warnings(present)
        : oneWarning(state);
      return Promise.resolve(Response.json(body));
    });
    const count = async () => {
      const result = await fetchActiveAlerts();
      return result.status === "ok" ? result.activeCount : result.status;
    };
    const state = async () => {
      const result = await fetchPublicAlert("a");
      return result.status === "ok"
        ? result.alert.lifecycle_state
        : result.status;
    };
    // The summary is read first, the warning itself six seconds later.
    expect(await count()).toBe(1);
    vi.advanceTimersByTime(6000);
    expect(await state()).toBe("PUBLISHED");
    present = [];
    // The summary's time is over, a copy of the warning made then would not be.
    vi.advanceTimersByTime(2000);
    expect(await count()).toBe(0);
    expect(await state()).toBe("CANCELLED");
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
