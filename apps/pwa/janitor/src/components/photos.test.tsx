// @vitest-environment jsdom
import { File as NodeFile } from "node:buffer";
import { createWorkOutbox } from "@barrelsgd/pwa-kit/lib/work-outbox";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CleanerWork } from "@/components/cleaner-work";
import { MAX_WAITING_PHOTOS, memoryPhotos } from "@/lib/photo-store";
import { JanitorSession, parseLogin } from "@/lib/session";
import type { WorkPayload } from "@/lib/work-queue";
import { deleteJobs, workSender, workStore } from "@/lib/work-queue";
import type { Handler } from "@/test/janitor-fetch";
import {
  countCalls,
  json,
  loginBody,
  ORIGIN,
  routeFetch,
} from "@/test/janitor-fetch";

vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@barrelsgd/pwa-kit/components/barcode-camera", () => ({
  BarcodeCamera: () => null,
}));

const SHIFTS = "GET /api/v1/janitorial/me/shift-assignments";
const VISITS = "GET /api/v1/janitorial/me/visits";
const SETUP = "GET /api/v1/janitorial/me/photo-upload";
const CREATE = "POST /api/v1/storage/uploads";
const PUT = "PUT /bucket/photo-1";
const VISIT_ID = "11111111-2222-4333-8444-555555555555";
const UPLOAD_ID = "33333333-2222-4333-8444-555555555555";
const FILE_ID = "44444444-2222-4333-8444-555555555555";
const COMPLETE = `POST /api/v1/storage/uploads/${UPLOAD_ID}/complete`;
const ATTACH = `POST /api/v1/janitorial/me/visits/${VISIT_ID}/photos`;
const DONE = `POST /api/v1/janitorial/me/visits/${VISIT_ID}/complete`;
const SHIFT_ID = "99999999-2222-4333-8444-555555555555";
const OWNER = "7b8c9d0e-1f2a-4b3c-8d4e-5f6a7b8c9d0e";
const NOW = () => new Date("2026-12-10T16:00:00Z");

const RE_KEPT = /photos? kept/u;
const RE_IN_AREA = /You are in Washroom 1/u;
const RE_FULL = /Photo storage on this phone is full/u;
const RE_SAVING = /Saving the photo/u;
const RE_LIMIT = /at most 5 photos/u;

const shift = {
  id: SHIFT_ID,
  workDate: "2026-12-10",
  shiftName: "Morning",
  startsAt: "06:00",
  endsAt: "14:00",
  zoneId: 1,
  zoneName: "Terminal",
  note: null,
  areas: [{ id: 7, code: "a7", name: "Washroom 1", buildingId: 1 }],
};
const visit = {
  id: VISIT_ID,
  areaId: 7,
  areaCode: "a7",
  areaName: "Washroom 1",
  shiftAssignmentId: SHIFT_ID,
  startedAt: "2026-12-10T10:00:00Z",
  completedAt: null,
};

function stored() {
  return {
    id: FILE_ID,
    organisation_id: "example-cleaning",
    app: "janitorial",
    purpose: "janitorial-photo",
    content_type: "image/jpeg",
    size_bytes: 3,
    status: "complete",
    created_at: "2026-12-10T10:00:00Z",
    completed_at: "2026-12-10T10:00:01Z",
  };
}

function routes(overrides: Record<string, Handler> = {}) {
  return {
    [SHIFTS]: () => json(200, [shift]),
    [VISITS]: () => json(200, [visit]),
    [SETUP]: () =>
      json(200, { ready: true, organisationId: "example-cleaning" }),
    [CREATE]: () =>
      json(201, {
        id: UPLOAD_ID,
        method: "PUT",
        url: "https://spaces.example.test/bucket/photo-1",
        headers: { "Content-Type": "image/jpeg" },
        expires_at: "2026-12-10T17:00:00Z",
        max_bytes: 10_000_000,
      }),
    [PUT]: () => new Response(null, { status: 200 }),
    [DONE]: () => json(200, { ...visit, completedAt: "2026-12-10T10:05:00Z" }),
    [COMPLETE]: () => json(200, stored()),
    [ATTACH]: () =>
      json(201, {
        id: UPLOAD_ID,
        fileId: FILE_ID,
        organisationId: "example-cleaning",
        createdAt: "2026-12-10T10:00:02Z",
      }),
    ...overrides,
  };
}

function setup() {
  const session = new JanitorSession({ origin: ORIGIN, storage: null });
  session.adopt(parseLogin(loginBody({})));
  const photos = memoryPhotos();
  const queue = createWorkOutbox<WorkPayload>({
    ownerId: OWNER,
    send: workSender(session, photos),
    store: workStore(OWNER),
  });
  render(
    <CleanerWork
      now={NOW}
      ownerId={OWNER}
      photos={photos}
      queue={queue}
      session={session}
    />
  );
  return { photos, queue, session };
}

// Not hex, so it cannot appear inside a random UUID key.
const PHOTO_BYTES = "photo-bytes-xyz";

function pick(label: string) {
  const file = new NodeFile([PHOTO_BYTES], "p.jpg", { type: "image/jpeg" });
  fireEvent.change(screen.getByLabelText(label), { target: { files: [file] } });
}

/** Opens the area being cleaned from Today; that is where its photos are taken. */
async function openArea() {
  fireEvent.click(await screen.findByRole("button", { name: RE_IN_AREA }));
  await screen.findByRole("button", { name: "Take a photo" });
}

function setOnline(value: boolean) {
  vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(value);
}

beforeEach(() => {
  // Node's Request uses its own signal and file implementations in this test.
  vi.stubGlobal("AbortSignal", new Request(ORIGIN).signal.constructor);
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("photo proof", () => {
  it("shows no photo control when photos are not set up", async () => {
    routeFetch(
      routes({
        [SETUP]: () => json(200, { ready: false, organisationId: null }),
      })
    );
    setup();
    await screen.findByText("Washroom 1");
    fireEvent.click(await screen.findByRole("button", { name: RE_IN_AREA }));
    expect(screen.queryByLabelText("Take a photo")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Done here" })
    ).toBeInTheDocument();
  });

  it("keeps a photo offline in the phone's store and sends it once on reconnect", async () => {
    const spy = routeFetch(routes());
    const { photos, queue } = setup();
    await openArea();
    setOnline(false);
    pick("Take a photo");
    expect(await screen.findByText(RE_KEPT)).toBeInTheDocument();
    expect((await photos.all()).length).toBe(1);
    // The bytes are in the photo store, not in localStorage.
    expect(window.localStorage.getItem(`janitor.work.${OWNER}`)).not.toContain(
      PHOTO_BYTES
    );
    expect(countCalls(spy, CREATE)).toBe(0);

    setOnline(true);
    await queue.flush();
    await queue.flush();
    expect(countCalls(spy, CREATE)).toBe(1);
    expect(countCalls(spy, PUT)).toBe(1);
    const put = spy.mock.calls.find(
      ([request]) => request.method === "PUT"
    )?.[0];
    expect(await put?.text()).toBe(PHOTO_BYTES);
    expect(countCalls(spy, COMPLETE)).toBe(1);
    expect(countCalls(spy, ATTACH)).toBe(1);
    expect((await photos.all()).length).toBe(0);
    expect(queue.list()).toEqual([]);
  });

  it("remembers a finished upload and only attaches on the next try", async () => {
    let attachUp = false;
    const spy = routeFetch(
      routes({
        [ATTACH]: () =>
          attachUp
            ? json(201, {
                id: UPLOAD_ID,
                fileId: FILE_ID,
                organisationId: "example-cleaning",
                createdAt: "2026-12-10T10:00:02Z",
              })
            : json(503, { detail: "later" }),
      })
    );
    const { photos, queue } = setup();
    await openArea();
    setOnline(false);
    pick("Take a photo");
    await screen.findByText(RE_KEPT);
    setOnline(true);
    await queue.flush();
    expect(queue.list()[0]?.payload).toMatchObject({ fileId: FILE_ID });
    expect((await photos.all()).length).toBe(1);
    attachUp = true;
    // Inside the wait nothing is tried; after it, only the attach is.
    await queue.flush();
    expect(countCalls(spy, ATTACH)).toBe(1);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(Date.now() + 10 * 60_000));
    try {
      await queue.flush();
    } finally {
      vi.useRealTimers();
    }
    expect(countCalls(spy, CREATE)).toBe(1);
    expect(countCalls(spy, ATTACH)).toBe(2);
    expect((await photos.all()).length).toBe(0);
  });

  it("treats an already attached photo as sent", async () => {
    routeFetch(
      routes({
        [ATTACH]: () => json(409, { detail: "This photo is already attached" }),
      })
    );
    const { photos, queue } = setup();
    await openArea();
    pick("Take a photo");
    await screen.findByText(RE_KEPT);
    await queue.flush();
    expect(queue.list()).toEqual([]);
    expect((await photos.all()).length).toBe(0);
  });

  it("refuses at once and deletes the bytes when photos are not set up for the company", async () => {
    routeFetch(
      routes({
        [CREATE]: () =>
          json(409, {
            detail: "Photo uploads are not set up for your company yet",
          }),
      })
    );
    const { photos, queue } = setup();
    await openArea();
    pick("Take a photo");
    await screen.findByText(RE_KEPT);
    await queue.flush();
    expect(queue.list()[0]).toMatchObject({
      rejectCode: "photo-unavailable",
      status: "rejected",
    });
    expect((await photos.all()).length).toBe(0);
  });

  it("says so when the phone's photo storage is full, and keeps nothing", async () => {
    routeFetch(routes());
    const { photos } = setup();
    await openArea();
    for (let i = 0; i < MAX_WAITING_PHOTOS; i += 1) {
      await photos.put({
        blob: new Blob(["x"]),
        id: `held-${i}`,
        ownerId: OWNER,
        storedAt: "2026-12-10T10:00:00Z",
      });
    }
    pick("Take a photo");
    expect(await screen.findByText(RE_FULL)).toBeInTheDocument();
    expect((await photos.all()).length).toBe(MAX_WAITING_PHOTOS);
  });

  it("allows at most five photos for one visit", async () => {
    routeFetch(routes());
    const { queue } = setup();
    await openArea();
    setOnline(false);
    for (let i = 0; i < 5; i += 1) {
      pick("Take a photo");
      await waitFor(() =>
        expect(queue.list().filter((j) => j.kind === "photo")).toHaveLength(
          i + 1
        )
      );
      // The photo is in the queue a moment before the next one can be taken.
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "Take a photo" })
        ).toBeEnabled()
      );
    }
    pick("Take a photo");
    expect(await screen.findByText(RE_LIMIT)).toBeInTheDocument();
  });

  it("a photo that cannot upload never holds a scan or Mark done, waits between tries and is given up after five", async () => {
    let now = new Date("2026-12-10T16:00:00Z");
    const spy = routeFetch(
      routes({ [PUT]: () => new Response(null, { status: 500 }) })
    );
    const { photos, queue } = setup();
    await openArea();
    setOnline(false);
    pick("Take a photo");
    await screen.findByText(RE_KEPT);
    // Behind the photo: a job that must still go out.
    await queue.enqueue("complete", {
      type: "complete",
      visitId: VISIT_ID,
      areaName: "Washroom 1",
    });
    setOnline(true);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      for (let i = 0; i < 5; i += 1) {
        vi.setSystemTime(now);
        await queue.flush();
        now = new Date(now.getTime() + 30 * 60_000);
      }
    } finally {
      vi.useRealTimers();
    }
    expect(countCalls(spy, DONE)).toBe(1);
    // Five tries, each one ticket; then it is given up and the bytes are gone.
    expect(countCalls(spy, CREATE)).toBe(5);
    expect(queue.list().map((j) => [j.kind, j.status, j.rejectCode])).toEqual([
      ["photo", "rejected", "photo-failed"],
    ]);
    expect((await photos.all()).length).toBe(0);
  });

  it("does not try a photo again before its wait is over", async () => {
    const spy = routeFetch(
      routes({ [PUT]: () => new Response(null, { status: 500 }) })
    );
    const { queue } = setup();
    await openArea();
    pick("Take a photo");
    await screen.findByText(RE_KEPT);
    await queue.flush();
    await queue.flush();
    expect(countCalls(spy, CREATE)).toBe(1);
  });

  it("keeps no photo that finishes after sign-out", async () => {
    routeFetch(routes());
    const { photos, queue } = setup();
    await openArea();
    queue.clear();
    pick("Take a photo");
    await waitFor(() => expect(screen.queryByText(RE_SAVING)).toBeNull());
    expect(await photos.all()).toEqual([]);
    expect(queue.list()).toEqual([]);
  });

  it("deletes the photos of the counted jobs, and no others", async () => {
    const photos = memoryPhotos();
    await photos.put({
      blob: new Blob(["x"]),
      id: "a",
      ownerId: OWNER,
      storedAt: "2026-12-10T10:00:00Z",
    });
    await photos.put({
      blob: new Blob(["y"]),
      id: "b",
      ownerId: "someone-else",
      storedAt: "2026-12-10T10:00:00Z",
    });
    const left = async () => (await photos.all()).map((photo) => photo.id);
    const storedAt = new Date().toISOString();
    const jobOf = (blobId: string, ownerId: string) => ({
      key: `job-${blobId}`,
      kind: "photo",
      ownerId,
      payload: {
        areaName: "Lobby",
        blobId,
        organisationId: "org",
        target: { id: "v", kind: "visit" },
        type: "photo",
      },
      status: "pending",
      storedAt,
    });
    window.localStorage.setItem(
      `janitor.work.${OWNER}`,
      JSON.stringify([jobOf("a", OWNER)])
    );
    window.localStorage.setItem(
      "janitor.work.someone-else",
      JSON.stringify([jobOf("b", "someone-else")])
    );
    deleteJobs(
      [{ key: "job-a", ownerId: OWNER, refused: false }],
      undefined,
      photos
    );
    await waitFor(async () => expect(await left()).toEqual(["b"]));
    expect(window.localStorage.getItem(`janitor.work.${OWNER}`)).toBeNull();
    expect(window.localStorage.getItem("janitor.work.someone-else")).toContain(
      "job-b"
    );
  });
});

describe("closing the tab", () => {
  it("drops a refresh that answers after the tab has closed", async () => {
    let answerShifts: (response: Response) => void = () => undefined;
    const spy = routeFetch(
      routes({
        [SHIFTS]: () =>
          new Promise<Response>((resolve) => {
            answerShifts = resolve;
          }),
      })
    );
    setup();
    await waitFor(() => expect(countCalls(spy, SHIFTS)).toBe(1));
    cleanup();
    answerShifts(json(200, [shift]));
    // Let the late answer settle: the photo set-up is never asked for.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(countCalls(spy, SETUP)).toBe(0);
  });
});
