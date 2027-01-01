import type { Payload, SanitizedConfig } from "payload";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fillFilePublicationsNow, pickerIgnoresSelector } from "./tenants";

describe("the publication selector and the file picker", () => {
  const narrowed = { tenant: { equals: 2 } };
  const config = pickerIgnoresSelector({
    collections: [{ slug: "media", admin: { baseFilter: () => narrowed } }],
  } as unknown as SanitizedConfig);
  const ask = (referer?: string, action = true) =>
    config.collections[0]?.admin.baseFilter?.({
      req: {
        headers: new Headers({
          ...(referer && { referer }),
          ...(action && { "next-action": "a1" }),
        }),
      },
    } as never);

  it("narrows the media library", () => {
    expect(ask("http://localhost/admin/collections/media")).toEqual(narrowed);
    expect(ask()).toEqual(narrowed);
  });

  it("narrows a page opened from a post", () => {
    expect(
      ask("http://localhost/admin/collections/desk-updates/1", false)
    ).toEqual(narrowed);
  });

  it.each(["collections/desk-updates/1", "globals/card-pictures"])(
    "leaves the picker on %s to the field's own filter",
    (page) => {
      expect(ask(`http://localhost/admin/${page}`)).toBeNull();
    }
  );
});

describe("the fill of files without a publication", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("runs hourly, and again soon after a failure", async () => {
    vi.useFakeTimers();
    const find = vi.fn().mockRejectedValue(new Error("down"));
    const payload = { find, logger: { error: vi.fn() } } as unknown as Payload;
    const after = async (minutes: number) => {
      await vi.advanceTimersByTimeAsync(minutes * 60_000);
      fillFilePublicationsNow(payload);
      await vi.advanceTimersByTimeAsync(0);
    };
    await after(0);
    await after(1);
    expect(find).toHaveBeenCalledTimes(1);
    await after(5);
    expect(find).toHaveBeenCalledTimes(2);
  });
});
