// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JanitorSession, parseLogin } from "@/lib/session";
import { useWorkQueue } from "@/lib/use-work-queue";
import { purgeExpiredWork, workSender } from "@/lib/work-queue";
import {
  countCalls,
  json,
  loginBody,
  ORIGIN,
  routeFetch,
} from "@/test/janitor-fetch";

const ME = "user-me";
const OTHER = "user-other";
/** The person of `loginBody`. */
const SIGNED_IN = "7b8c9d0e-1f2a-4b3c-8d4e-5f6a7b8c9d0e";
const OTHER_ID = "0a1b2c3d-1f2a-4b3c-8d4e-5f6a7b8c9d0e";
const START = "POST /api/v1/janitorial/me/visits";
const NOW = new Date("2026-12-11T12:00:00Z");

function job(storedAt: string, status: "pending" | "rejected" = "pending") {
  return {
    key: `k-${storedAt}-${status}`,
    kind: "scan",
    ownerId: ME,
    payload: { type: "scan", qrToken: "tok" },
    status,
    storedAt,
  };
}

function session() {
  const next = new JanitorSession({ origin: ORIGIN, storage: null });
  next.adopt(parseLogin(loginBody({})));
  return next;
}

beforeEach(() => {
  window.localStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useWorkQueue", () => {
  it("wipes the person's waiting jobs when their session ends, and nobody else's", async () => {
    const active = session();
    routeFetch({
      "POST /api/v1/auth/sessions/refresh": () => json(401, { detail: "no" }),
    });
    window.localStorage.setItem(
      `janitor.work.${ME}`,
      JSON.stringify([job(new Date().toISOString())])
    );
    renderHook(() => useWorkQueue(active, ME));
    expect(window.localStorage.getItem(`janitor.work.${ME}`)).not.toBeNull();
    // Kept by another window, after this person had signed in.
    window.localStorage.setItem(`janitor.work.${OTHER}`, "[]");
    await expect(active.refresh(null)).rejects.toThrow();
    expect(window.localStorage.getItem(`janitor.work.${ME}`)).toBeNull();
    expect(window.localStorage.getItem(`janitor.work.${OTHER}`)).not.toBeNull();
  });

  it("wipes another person's waiting work when someone else signs in", () => {
    const active = session();
    window.localStorage.setItem(
      `janitor.work.${OTHER}`,
      JSON.stringify([{ ...job(new Date().toISOString()), ownerId: OTHER }])
    );
    window.localStorage.setItem(
      `janitor.work.${ME}`,
      JSON.stringify([job(new Date().toISOString())])
    );
    renderHook(() => useWorkQueue(active, ME));
    expect(window.localStorage.getItem(`janitor.work.${OTHER}`)).toBeNull();
    expect(window.localStorage.getItem(`janitor.work.${ME}`)).not.toBeNull();
  });
});

describe("purgeExpiredWork", () => {
  it("drops expired jobs of any owner and keeps the rest", () => {
    window.localStorage.setItem(
      `janitor.work.${OTHER}`,
      JSON.stringify([job("2026-12-10T00:00:00Z")])
    );
    window.localStorage.setItem(
      `janitor.work.${ME}`,
      JSON.stringify([job("2026-12-10T00:00:00Z"), job("2026-12-11T11:00:00Z")])
    );
    window.localStorage.setItem("pwa-kit.install.janitor", "x");
    purgeExpiredWork(NOW);
    expect(window.localStorage.getItem(`janitor.work.${OTHER}`)).toBeNull();
    const kept = JSON.parse(
      window.localStorage.getItem(`janitor.work.${ME}`) ?? "[]"
    );
    expect(kept).toHaveLength(1);
    expect(kept[0].storedAt).toBe("2026-12-11T11:00:00Z");
    expect(window.localStorage.getItem("pwa-kit.install.janitor")).toBe("x");
  });
});

describe("workSender", () => {
  it("refuses a finished visit that the server no longer knows (404)", async () => {
    routeFetch({
      "POST /api/v1/janitorial/me/visits/11111111-2222-4333-8444-555555555555/complete":
        () => json(404, { detail: "Visit not found" }),
    });
    const result = await workSender(session())({
      key: "k",
      kind: "complete",
      ownerId: SIGNED_IN,
      payload: {
        type: "complete",
        visitId: "11111111-2222-4333-8444-555555555555",
        areaName: "Lobby",
      },
      status: "pending",
      storedAt: NOW.toISOString(),
    });
    expect(result).toEqual({ outcome: "rejected", code: "visit-gone" });
  });

  const scan = {
    key: "k",
    kind: "scan",
    ownerId: SIGNED_IN,
    payload: { type: "scan" as const, qrToken: "tok" },
    status: "pending" as const,
    storedAt: NOW.toISOString(),
  };

  it("sends nothing of somebody else's", async () => {
    const spy = routeFetch({});
    const result = await workSender(session())({ ...scan, ownerId: OTHER });
    expect(result).toEqual({ outcome: "retry" });
    expect(spy).not.toHaveBeenCalled();
  });

  it("does not send a job again as the person a token renewal brought", async () => {
    const other = loginBody({ accessToken: "access-two" });
    const spy = routeFetch({
      [START]: () => json(401, { detail: "no" }),
      "POST /api/v1/auth/sessions/refresh": () =>
        json(200, { ...other, user: { ...other.user, id: OTHER_ID } }),
    });
    const active = session();
    expect(await workSender(active)(scan)).toMatchObject({ outcome: "retry" });
    expect(countCalls(spy, START)).toBe(1);
    // The other person's session is not ended by it.
    expect(active.person()?.id).toBe(OTHER_ID);
  });
});
