// @vitest-environment jsdom
// A second person signs in, in another window, while the first person's session
// is still stored on the phone.
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JanitorApp } from "@/components/janitor-app";
import { keepLabelFromPath } from "@/lib/pending-label";
import { SESSION_STORAGE_KEY } from "@/lib/session";
import type { Routes } from "@/test/janitor-fetch";
import { countCalls, json, loginBody, routeFetch } from "@/test/janitor-fetch";

vi.mock("@/env", () => ({
  env: {
    API_URL: "https://api.example.test",
    AUTH_URL: "https://auth.example.test",
    SITE_URL: "https://janitor.barrels.gd",
  },
}));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@barrelsgd/pwa-kit/components/barcode-camera", () => ({
  BarcodeCamera: () => null,
}));

const REFRESH = "POST /api/v1/auth/sessions/refresh";
const LOGOUT = "POST /api/v1/auth/sessions/logout";
const REDEEM = "POST /api/v1/auth/apps/janitor/handoff/redeem";
const START = "POST /api/v1/janitorial/me/visits";
const PENDING_KEY = "barrels:sign-in:pending";
const STATE = "state-value-0123456789";
const SECOND_ID = "11111111-1f2a-4b3c-8d4e-5f6a7b8c9d0e";
const RE_NOT_FINISHED = /did not finish/u;
const RE_NO_CONNECTION = /No connection/u;

const FIRST = loginBody({ accessToken: "access-first", sessionToken: "s-2" });
const SECOND = loginBody({
  accessToken: "access-second",
  email: "second@example.test",
  sessionToken: "s-second",
  userId: SECOND_ID,
});

/** This window started a sign-in; the first person's session is on the phone. */
function comeBack(query = `?code=one-use-code-0123456789&state=${STATE}`) {
  window.localStorage.setItem(SESSION_STORAGE_KEY, "s-1");
  window.sessionStorage.setItem(
    PENDING_KEY,
    JSON.stringify({ state: STATE, verifier: "v".repeat(43) })
  );
  window.history.replaceState(null, "", `/${query}`);
}

function routes(overrides: Routes = {}) {
  return routeFetch({
    [LOGOUT]: () => new Response(null, { status: 204 }),
    [REDEEM]: () => json(200, SECOND),
    [REFRESH]: () => json(200, FIRST),
    "GET /api/v1/janitorial/me/photo-upload": () =>
      json(200, { organisationId: null, ready: false }),
    "GET /api/v1/janitorial/me/shift-assignments": () => json(200, []),
    "GET /api/v1/janitorial/me/visits": () => json(200, []),
    ...overrides,
  });
}

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
  window.localStorage.clear();
  window.history.replaceState(null, "", "/");
});

describe("a second sign-in on a shared phone", () => {
  it("records work made in that window under the person who just signed in", async () => {
    comeBack();
    keepLabelFromPath("/a/v1.a7.sig");
    const startedAs: (string | null)[] = [];
    routes({
      [START]: (request) => {
        startedAs.push(request.headers.get("Authorization"));
        return json(422, { detail: "no" });
      },
    });
    render(<JanitorApp />);

    await waitFor(() => expect(startedAs).toHaveLength(1));
    expect(startedAs).toEqual(["Bearer access-second"]);
  });

  it("replaces the first person's session and ends it on the server", async () => {
    comeBack();
    const ended: unknown[] = [];
    const spy = routes({
      [LOGOUT]: async (request) => {
        ended.push(await request.json());
        return new Response(null, { status: 204 });
      },
    });
    render(<JanitorApp />);

    await screen.findByRole("heading", { name: "Today" });
    expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBe("s-second");
    expect(ended).toEqual([{ session_token: "s-1" }]);
    expect(countCalls(spy, REDEEM)).toBe(1);
    expect(countCalls(spy, REFRESH)).toBe(0);
  });

  it("signs the second person in even when the old session cannot be ended", async () => {
    comeBack();
    routes({ [LOGOUT]: () => Promise.reject(new TypeError("offline")) });
    render(<JanitorApp />);

    await screen.findByRole("heading", { name: "Today" });
    expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBe("s-second");
  });

  it("keeps the same person's waiting work when they sign in twice", async () => {
    comeBack();
    const kept = `janitor.work.${FIRST.user.id}`;
    const job = {
      key: "k",
      kind: "scan",
      ownerId: FIRST.user.id,
      payload: { qrToken: "v1.a7.sig", type: "scan" },
      status: "pending",
      storedAt: new Date().toISOString(),
    };
    window.localStorage.setItem(kept, JSON.stringify([job]));
    routes({
      [REDEEM]: () => json(200, { ...FIRST, session_token: "s-again" }),
      [START]: () => Promise.reject(new TypeError("offline")),
    });
    render(<JanitorApp />);

    await screen.findByRole("heading", { name: "Today" });
    expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBe("s-again");
    expect(window.localStorage.getItem(kept)).toContain("v1.a7.sig");
  });

  it.each([
    [
      "expired or already used",
      () => json(400, { detail: "no" }),
      RE_NOT_FINISHED,
    ],
    [
      "without a connection",
      () => Promise.reject(new TypeError("offline")),
      RE_NO_CONNECTION,
    ],
  ])(
    "says so at sign-in when it is refused: %s",
    async (_why, redeem, words) => {
      comeBack();
      const spy = routes({ [REDEEM]: redeem });
      render(<JanitorApp />);

      expect(await screen.findByRole("alert")).toHaveTextContent(words);
      expect(
        screen.getByRole("heading", { name: "Sign in to Janitor" })
      ).toBeInTheDocument();
      // Nobody was signed out either: the first person's own window goes on.
      expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBe("s-1");
      expect(countCalls(spy, REFRESH)).toBe(0);
      expect(countCalls(spy, LOGOUT)).toBe(0);
    }
  );

  it("says so when the sign-in site sends this window's own attempt back refused", async () => {
    comeBack(`?error=access_denied&state=${STATE}`);
    const spy = routes();
    render(<JanitorApp />);

    expect(await screen.findByText(RE_NOT_FINISHED)).toBeInTheDocument();
    expect(spy).not.toHaveBeenCalled();
  });

  it("ignores the same address opened again", async () => {
    comeBack();
    routes();
    render(<JanitorApp />);
    await screen.findByRole("heading", { name: "Today" });
    cleanup();

    window.history.replaceState(
      null,
      "",
      `/?code=one-use-code-0123456789&state=${STATE}`
    );
    const spy = routes({ [REFRESH]: () => json(200, SECOND) });
    render(<JanitorApp />);
    await screen.findByRole("heading", { name: "Today" });
    expect(countCalls(spy, REDEEM)).toBe(0);
    expect(countCalls(spy, LOGOUT)).toBe(0);
    expect(window.location.search).toBe("");
  });
});
