import { ResponseError } from "@barrelsgd/api-client";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const getManaged = vi.fn();
const getPerson = vi.fn();
const chosen = vi.fn();

// React keeps an answer for one page view, and only on the server. This does the same
// for the tests: without ``cache`` around a read, each call asks again.
const pageView = vi.hoisted(() => {
  const kept: Map<string, unknown>[] = [];
  return {
    kept,
    next() {
      for (const answers of kept) answers.clear();
    },
  };
});
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  cache: (read: (...args: unknown[]) => unknown) => {
    const answers = new Map<string, unknown>();
    pageView.kept.push(answers);
    return (...args: unknown[]) => {
      const asked = JSON.stringify(args);
      if (!answers.has(asked)) answers.set(asked, read(...args));
      return answers.get(asked);
    };
  },
}));
vi.mock("@/lib/session", () => ({ getSession: async () => null }));
vi.mock("@/lib/api", () => ({ apiOptions: () => ({}) }));
vi.mock("./organiser-choice", () => ({ chosenOrganiser: () => chosen() }));
vi.mock("@barrelsgd/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@barrelsgd/api-client")>()),
  eventsGetManagedOrganiser: (...args: unknown[]) => getManaged(...args),
  eventsGetPerson: (...args: unknown[]) => getPerson(...args),
}));

const { getManagedAccess, getManagedOrganiser, getPersonByHandle } =
  await import("./events-api");

function refused(status: number) {
  return new ResponseError({
    data: {},
    status,
    statusText: "",
    request: new Request("http://api.test"),
    response: new Response(),
  });
}

function forbidden(detail: string, code?: string) {
  return new ResponseError({
    data: code ? { detail, code } : { detail },
    status: 403,
    statusText: "",
    request: new Request("http://api.test"),
    response: new Response(),
  });
}

const reject = (error: unknown) => ({
  unwrap: async () => Promise.reject(error),
});

beforeEach(() => pageView.next());

describe("getPersonByHandle", () => {
  it("asks once for a page and its title, and again for the next page view", async () => {
    getPerson.mockReset();
    getPerson.mockReturnValue(reject(refused(404)));
    await Promise.all([getPersonByHandle("dana"), getPersonByHandle("dana")]);
    expect(getPerson).toHaveBeenCalledTimes(1);
    await getPersonByHandle("alex");
    expect(getPerson).toHaveBeenCalledTimes(2);
    pageView.next();
    await getPersonByHandle("dana");
    expect(getPerson).toHaveBeenCalledTimes(3);
  });

  it.each([
    [404, null],
    [429, "busy"],
  ])("reads a %i as %s, not as a failure", async (status, expected) => {
    getPerson.mockReturnValue(reject(refused(status)));
    expect(await getPersonByHandle("dana")).toBe(expected);
  });

  it("lets any other failure throw to the error boundary", async () => {
    getPerson.mockReturnValue(reject(refused(503)));
    await expect(getPersonByHandle("dana")).rejects.toMatchObject({
      status: 503,
    });
  });
});

describe("getManagedAccess", () => {
  beforeEach(() => {
    getManaged.mockReset();
    chosen.mockReset();
    chosen.mockResolvedValue(undefined);
  });

  it("tells 'Events switched off' apart from 'no organiser' by the API's code", async () => {
    getManaged.mockReturnValue(
      reject(
        forbidden(
          "Barrels Events isn't enabled for this organisation",
          "EVENTS_NOT_ENABLED"
        )
      )
    );
    expect(await getManagedAccess()).toEqual({ kind: "events-disabled" });
    expect(await getManagedOrganiser()).toBeNull();

    pageView.next();
    getManaged.mockReturnValue(
      reject(forbidden("You're not a member of an organiser yet"))
    );
    expect(await getManagedAccess()).toEqual({ kind: "no-organiser" });
  });

  it("does not trust the wording of a 403 that carries no code", async () => {
    getManaged.mockReturnValue(
      reject(forbidden("Barrels Events isn't enabled for this organisation"))
    );
    expect(await getManagedAccess()).toEqual({ kind: "no-organiser" });
  });

  it("treats a 403 without a readable message as no organiser", async () => {
    getManaged.mockReturnValue(reject(forbidden("")));
    expect(await getManagedAccess()).toEqual({ kind: "no-organiser" });
  });

  it("falls back to the default organiser when a remembered one is refused", async () => {
    chosen.mockResolvedValue("old-crew");
    getManaged
      .mockReturnValueOnce(
        reject(forbidden("You're not a member of an organiser yet"))
      )
      .mockReturnValueOnce(
        reject(
          forbidden(
            "Barrels Events isn't enabled for this organisation",
            "EVENTS_NOT_ENABLED"
          )
        )
      );
    expect(await getManagedAccess()).toEqual({ kind: "events-disabled" });
    expect(getManaged).toHaveBeenCalledTimes(2);
  });

  it("lets other failures throw to the error boundary", async () => {
    getManaged.mockReturnValue(reject(new Error("boom")));
    const err = await getManagedAccess().catch((e: unknown) => e);
    expect(String(err)).toBe("Error: boom");
  });
});
