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
const media = {
  alt: "An invented cloud",
  mimeType: "image/png",
  url: "https://cms.example/a.png",
};
const entry = { image: media, credit: "Photo: GMS" };

/** What Payload hands a field's validator, as far as these checks read it. */
const options = (siblingData: object, extra: object = {}) =>
  ({
    req: { t: (key: string) => key, payload: { config: {} } },
    siblingData,
    ...extra,
  }) as never;

/** The admin sends dates as ISO strings, whatever the field type says. */
const showUntil = (value: string | null, given: never) =>
  checkShowUntil(value as unknown as Date, given);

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
    const shown = options({ image: 1 }, { maxLength: 120 });
    expect(checkPictureCredit("  ", shown)).not.toBe(true);
    expect(checkPictureCredit(undefined, shown)).not.toBe(true);
    expect(checkPictureCredit("Photo: GMS", shown)).toBe(true);
    expect(checkPictureCredit("", options({}, { maxLength: 120 }))).toBe(true);
  });

  it("keeps the length limit on the credit", () => {
    const shown = options({ image: 1 }, { maxLength: 120 });
    expect(checkPictureCredit("x".repeat(5000), shown)).not.toBe(true);
    expect(checkPictureCredit("x".repeat(120), shown)).toBe(true);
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

  it("refuses a take-down time before the show-from time", async () => {
    const after = options({ showFrom: "2026-11-02T00:00:00Z" });
    expect(await showUntil("2026-11-01T00:00:00Z", after)).not.toBe(true);
    expect(await showUntil("2026-11-03T00:00:00Z", after)).toBe(true);
    expect(await showUntil(null, after)).toBe(true);
    expect(await showUntil("2026-11-01T00:00:00Z", options({}))).toBe(true);
  });

  it("refuses something that is not a date", async () => {
    expect(await showUntil("not a date", options({}))).not.toBe(true);
  });
});

describe("card pictures access", () => {
  const { read, readVersions, update } = CardPictures.access ?? {};
  const as = (user: object | null) => ({ req: { user } }) as never;
  const holder = { id: 1, permissionKeys: ["cms.homepage.manage"] };
  const writer = { id: 2, permissionKeys: ["cms.article.manage"] };

  it("lets only the homepage permission change them", () => {
    expect(update?.(as(holder))).toBe(true);
    expect(update?.(as({ id: 3, isSuperuser: true }))).toBe(true);
    expect(update?.(as(writer))).toBe(false);
    expect(update?.(as(null))).toBe(false);
  });

  it("lets signed-in staff read the schedule, never the public", () => {
    for (const rule of [read, readVersions]) {
      expect(rule?.(as(writer))).toBe(true);
      expect(rule?.(as(null))).toBe(false);
    }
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

  it("skips a picture whose file was replaced with something else", () => {
    for (const mimeType of ["application/pdf", "video/mp4", undefined]) {
      const replaced = { ...entry, image: { ...media, mimeType } };
      expect(toCardPictures({ briefing: replaced }, NOW)).toEqual({});
    }
  });

  it("is empty before anyone adds a picture, and skips an unpopulated one", () => {
    expect(toCardPictures({}, NOW)).toEqual({});
    expect(
      toCardPictures({ briefing: { image: 4, credit: "Photo: GMS" } }, NOW)
    ).toEqual({});
  });
});
