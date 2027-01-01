// @vitest-environment jsdom
import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryPhotos } from "@/lib/photo-store";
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
  it("keeps the person's work when their session ends, and everybody else's", async () => {
    const active = session();
    routeFetch({
      "POST /api/v1/auth/sessions/refresh": () => json(401, { detail: "no" }),
    });
    const mine = JSON.stringify([job(new Date().toISOString())]);
    const theirs = JSON.stringify([
      { ...job(new Date().toISOString()), ownerId: OTHER },
    ]);
    window.localStorage.setItem(`janitor.work.${ME}`, mine);
    window.localStorage.setItem(`janitor.work.${OTHER}`, theirs);
    renderHook(() => useWorkQueue(active, ME));
    await expect(active.refresh(null)).rejects.toThrow();
    expect(window.localStorage.getItem(`janitor.work.${ME}`)).toBe(mine);
    expect(window.localStorage.getItem(`janitor.work.${OTHER}`)).toBe(theirs);
  });
  it("purges expired work from other owners on mount", () => {
    const fresh = new Date().toISOString();
    window.localStorage.setItem(
      `janitor.work.${OTHER}`,
      JSON.stringify([{ ...job("2020-01-01T00:00:00Z"), ownerId: OTHER }])
    );
    window.localStorage.setItem(
      `janitor.work.${ME}`,
      JSON.stringify([job(fresh)])
    );

    renderHook(() => useWorkQueue(null, null));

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

describe("purgeExpiredWork on a shared phone", () => {
  const KEY = `janitor.work.${OTHER}`;
  const at = (hoursAgo: number) =>
    new Date(NOW.getTime() - hoursAgo * 3_600_000).toISOString();
  const left = () =>
    JSON.parse(window.localStorage.getItem(KEY) ?? "[]") as {
      status: string;
    }[];

  it("drops waiting work after 12 hours and refused work after 24", () => {
    window.localStorage.setItem(
      KEY,
      JSON.stringify([
        job(at(11.9)),
        job(at(12.1)),
        job(at(23.9), "rejected"),
        job(at(24.1), "rejected"),
      ])
    );
    purgeExpiredWork(NOW);
    expect(left().map((row) => row.status)).toEqual(["pending", "rejected"]);
  });

  it("drops a queue it cannot read, and still the expired work of the next person", () => {
    window.localStorage.setItem("janitor.work.a", "{broken");
    window.localStorage.setItem(KEY, JSON.stringify([job(at(30))]));
    purgeExpiredWork(NOW);
    expect(window.localStorage.length).toBe(0);
  });

  it("gives work from a clock that ran ahead its 12 hours from now, no more", () => {
    window.localStorage.setItem(KEY, JSON.stringify([job(at(-500))]));
    purgeExpiredWork(NOW);
    expect(left()).toHaveLength(1);
    purgeExpiredWork(new Date(NOW.getTime() + 12.1 * 3_600_000));
    expect(left()).toHaveLength(0);
  });

  it("also runs when the app is shown again without a new start, and takes the photo along", async () => {
    const photos = memoryPhotos();
    for (const id of ["old", "coming"]) {
      await photos.put({
        blob: new Blob(["x"]),
        id,
        ownerId: OTHER,
        storedAt: at(13),
      });
    }
    const payload = {
      areaName: "Lobby",
      blobId: "old",
      organisationId: "org",
      target: { id: "v", kind: "visit" },
      type: "photo",
    };
    window.localStorage.setItem(
      KEY,
      JSON.stringify([{ ...job(at(13)), payload }])
    );
    purgeExpiredWork(NOW, undefined, photos, { open: null });
    // A photo whose job is not written yet stays.
    await waitFor(async () =>
      expect((await photos.all()).map((photo) => photo.id)).toEqual(["coming"])
    );
    renderHook(() => useWorkQueue(null, null));
    window.localStorage.setItem(KEY, JSON.stringify([job("2020-01-01")]));
    document.dispatchEvent(new Event("visibilitychange"));
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });
});

describe("workSender", () => {
  const complete = {
    key: "k",
    kind: "complete",
    ownerId: SIGNED_IN,
    payload: {
      type: "complete" as const,
      visitId: "11111111-2222-4333-8444-555555555555",
      areaName: "Lobby",
    },
    status: "pending" as const,
    storedAt: NOW.toISOString(),
  };
  const finish = `POST /api/v1/janitorial/me/visits/${complete.payload.visitId}/complete`;

  it("refuses a finished visit that the server no longer knows (404)", async () => {
    routeFetch({ [finish]: () => json(404, { detail: "Visit not found" }) });
    expect(await workSender(session())(complete)).toEqual({
      outcome: "rejected",
      code: "visit-gone",
    });
  });

  it("retries a queued visit completion after a server error (500)", async () => {
    routeFetch({ [finish]: () => json(500, { detail: "Server error" }) });
    expect(await workSender(session())(complete)).toEqual({
      outcome: "retry",
      retryAfterMs: 30_000,
    });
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
