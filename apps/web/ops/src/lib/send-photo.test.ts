import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PHOTO_EMPTY,
  PHOTO_FAILED,
  PHOTO_MAX_BYTES,
  PHOTO_NO_SESSION,
  PHOTO_NOT_SMALLER,
  PHOTO_WRONG_TYPE,
} from "@/lib/photo-rules";
import { readyPhoto, sendPhoto } from "@/lib/send-photo";

const blob = (size: number, type = "image/jpeg") =>
  new Blob([new Uint8Array(size)], { type });
const CAMERA = blob(6 * 1024 * 1024);

const close = vi.fn();
const draw = vi.fn();
/** What the canvas makes, one after the other. */
let made: (Blob | null)[] = [];
const sizes: number[][] = [];

beforeEach(() => {
  made = [];
  sizes.length = 0;
  vi.stubGlobal("createImageBitmap", () =>
    Promise.resolve({ close, height: 3000, width: 4000 })
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: draw,
  } as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (
    this: HTMLCanvasElement,
    done
  ) {
    sizes.push([this.width, this.height]);
    done(made.shift() ?? null);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("a photo from the camera", () => {
  it("of 6 MB is made smaller before it goes out", async () => {
    made = [blob(400_000)];
    const ready = await readyPhoto(CAMERA);
    expect(ready).toMatchObject({ photo: { size: 400_000 } });
    expect(sizes).toEqual([[1600, 1200]]);
    expect(close).toHaveBeenCalled();
  });

  it("is made smaller once more when it is still too large", async () => {
    made = [blob(PHOTO_MAX_BYTES + 1), blob(900_000)];
    const ready = await readyPhoto(CAMERA);
    expect(ready).toMatchObject({ photo: { size: 900_000 } });
    expect(sizes[1]).toEqual([1200, 900]);
  });

  it("is drawn the second way when the first one fails", async () => {
    vi.stubGlobal("createImageBitmap", () => Promise.reject(new Error("no")));
    const decode = vi.fn(() => Promise.resolve());
    vi.stubGlobal(
      "Image",
      class {
        height = 3000;
        src = "";
        width = 4000;
        decode = decode;
      }
    );
    vi.stubGlobal(
      "URL",
      Object.assign(URL, {
        createObjectURL: () => "blob:x",
        revokeObjectURL: vi.fn(),
      })
    );
    made = [blob(400_000)];
    await expect(readyPhoto(CAMERA)).resolves.toMatchObject({
      photo: { size: 400_000 },
    });
    expect(decode).toHaveBeenCalled();
  });

  it("never goes out empty when there is no canvas", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    made = [blob(500)];
    await expect(readyPhoto(CAMERA)).resolves.toEqual({
      problem: PHOTO_NOT_SMALLER,
    });
    const small = blob(5000);
    await expect(readyPhoto(small)).resolves.toEqual({ photo: small });
    await expect(readyPhoto(blob(5000, "image/heic"))).resolves.toEqual({
      problem: PHOTO_WRONG_TYPE,
    });
  });
});

it("that could not be read is not sent", async () => {
  await expect(readyPhoto(blob(0))).resolves.toEqual({ problem: PHOTO_EMPTY });
});

describe("sending it", () => {
  const send = (answer: () => Promise<Response>) => {
    vi.stubGlobal("fetch", vi.fn(answer));
    return sendPhoto("/api/photos/gaa", blob(5));
  };

  it("speaks of the session when the entry refuses a small photo", async () => {
    const plain = new Response("Request body is too large.", { status: 413 });
    await expect(send(() => Promise.resolve(plain))).resolves.toEqual({
      problem: PHOTO_NO_SESSION,
    });
  });

  it("speaks of the connection when it is lost or the answer is no answer", async () => {
    await expect(send(() => Promise.reject(new Error("x")))).resolves.toEqual({
      problem: PHOTO_FAILED,
    });
    const plain = new Response("Internal error", { status: 500 });
    await expect(send(() => Promise.resolve(plain))).resolves.toEqual({
      problem: PHOTO_FAILED,
    });
  });
});
