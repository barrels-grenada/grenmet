import { CARD_PICTURE_KINDS } from "@barrelsgd/gms/card-pictures";
import type { PayloadRequest } from "payload";
import { describe, expect, it, vi } from "vitest";
import { CardPictures } from "../globals/card-pictures";
import {
  checkPicture,
  checkPictureCredit,
  checkShowUntil,
  toCardPictures,
} from "./card-pictures";

const NOW = new Date("2026-11-01T17:00:00Z");
const media = { alt: "An invented cloud", url: "https://cms.example/a.png" };
const entry = { image: media, credit: "Photo: GMS" };

const request = (doc: unknown) =>
  ({
    req: {
      payload: { findByID: vi.fn().mockResolvedValue(doc) },
    } as unknown as PayloadRequest,
  }) as const;

describe("card pictures global", () => {
  it("has a picture for each kind of card", () => {
    expect(CardPictures.fields.map((f) => "name" in f && f.name)).toEqual(
      CARD_PICTURE_KINDS.map((kind) => kind.key)
    );
  });

  it("refuses a picture without a credit", () => {
    const siblingData = { image: 1 };
    expect(checkPictureCredit("  ", { siblingData })).not.toBe(true);
    expect(checkPictureCredit(undefined, { siblingData })).not.toBe(true);
    expect(checkPictureCredit("Photo: GMS", { siblingData })).toBe(true);
    expect(checkPictureCredit("", { siblingData: {} })).toBe(true);
  });

  it("refuses a picture without a text description, or not an image", async () => {
    const image = { alt: "An invented cloud", mimeType: "image/png" };
    expect(await checkPicture(1, request(image))).toBe(true);
    expect(await checkPicture(null, request(null))).toBe(true);
    expect(await checkPicture(1, request({ ...image, alt: " " }))).toMatch(
      "Alt text"
    );
    expect(
      await checkPicture(1, request({ ...image, mimeType: "video/mp4" }))
    ).not.toBe(true);
    expect(await checkPicture(1, request(null))).not.toBe(true);
  });

  it("refuses a take-down time before the show-from time", () => {
    const siblingData = { showFrom: "2026-11-02T00:00:00Z" };
    expect(checkShowUntil("2026-11-01T00:00:00Z", { siblingData })).not.toBe(
      true
    );
    expect(checkShowUntil("2026-11-03T00:00:00Z", { siblingData })).toBe(true);
    expect(checkShowUntil(null, { siblingData })).toBe(true);
    expect(checkShowUntil("2026-11-01T00:00:00Z", { siblingData: {} })).toBe(
      true
    );
  });
});

describe("toCardPictures", () => {
  it("sends the pictures showing now, with no staff fields", () => {
    expect(
      toCardPictures(
        {
          briefing: entry,
          marine: { ...entry, showFrom: "2026-11-02T00:00:00Z" },
          outlook: { ...entry, showUntil: "2026-11-01T00:00:00Z" },
          climate: { ...entry, credit: "" },
          week: {
            ...entry,
            showFrom: "2026-11-01T00:00:00Z",
            showUntil: "2026-11-02T00:00:00Z",
          },
        },
        NOW
      )
    ).toEqual({
      briefing: {
        alt: "An invented cloud",
        credit: "Photo: GMS",
        src: "https://cms.example/a.png",
      },
      week: {
        alt: "An invented cloud",
        credit: "Photo: GMS",
        src: "https://cms.example/a.png",
      },
    });
  });

  it("is empty before anyone adds a picture, and skips an unpopulated one", () => {
    expect(toCardPictures({}, NOW)).toEqual({});
    expect(
      toCardPictures({ briefing: { image: 4, credit: "Photo: GMS" } }, NOW)
    ).toEqual({});
  });
});
