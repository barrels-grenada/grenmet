import { describe, expect, it } from "vitest";
import { CONSENT_KEY, CONSENT_MS } from "./analytics-policy";
import {
  CONSENT_COOKIE,
  CONSENT_COOKIE_STAGING,
  CONSENT_LOCAL_KEY,
  CONSENT_MAX_AGE_MS,
  CONSENT_PURPOSES,
  CONSENT_VERSION,
  consentCookie,
  consentScope,
  cookielessCountingAllowed,
  cookieValues,
  DECLINE_COOKIE_MAX_AGE_MS,
  defaultConsentForCountry,
  effectiveConsent,
  OPT_IN_COUNTRIES,
  parseConsentCookie,
  parseLocalConsent,
  purposeAllowed,
  resolveConsent,
  serializeConsent,
  serializeLocalConsent,
  signalsDecline,
} from "./consent";

const NOW = Date.UTC(2026, 11, 5, 12);
const DAY = 24 * 60 * 60 * 1000;

describe("where a choice applies", () => {
  it("shares one choice across every production Barrels site", () => {
    for (const host of [
      "barrels.gd",
      "bookings.barrels.gd",
      "auth.barrels.gd",
      "Weather.Barrels.GD",
    ])
      expect(consentScope(host)).toEqual({
        cookie: CONSENT_COOKIE,
        domain: ".barrels.gd",
      });
  });

  it("keeps staging apart from production, shared across staging sites", () => {
    for (const host of ["staging.barrels.gd", "auth.staging.barrels.gd"])
      expect(consentScope(host)).toEqual({
        cookie: CONSENT_COOKIE_STAGING,
        domain: ".staging.barrels.gd",
      });
    expect(CONSENT_COOKIE_STAGING).not.toBe(CONSENT_COOKIE);
  });

  it("gives every other host a choice of its own", () => {
    for (const host of [
      "localhost",
      "babydollbeautybar.com",
      "weather.gd",
      // Look-alikes are not Barrels hosts.
      "notbarrels.gd",
      "barrels.gd.example.com",
    ])
      expect(consentScope(host)).toEqual({
        cookie: CONSENT_COOKIE,
        domain: null,
      });
  });
});

describe("the cookie", () => {
  it("holds only the version, the choice and when it was made", () => {
    const value = serializeConsent({ choice: "accepted", decidedAt: NOW });
    expect(value).toBe(`${CONSENT_VERSION}.accepted.${NOW}`);
    expect(parseConsentCookie(value, NOW)).toEqual({
      choice: "accepted",
      decidedAt: NOW,
    });
  });

  it("is written for all of Barrels with the attributes a shared choice needs", () => {
    const cookie = consentCookie(
      { choice: "declined", decidedAt: NOW },
      { hostname: "bookings.barrels.gd", protocol: "https:" },
      NOW
    );
    expect(cookie.split("; ")).toEqual([
      `${CONSENT_COOKIE}=${CONSENT_VERSION}.declined.${NOW}`,
      `Max-Age=${DECLINE_COOKIE_MAX_AGE_MS / 1000}`,
      "Path=/",
      "SameSite=Lax",
      "Domain=.barrels.gd",
      "Secure",
    ]);
  });

  it("uses the staging name and domain on staging", () => {
    const cookie = consentCookie(
      { choice: "accepted", decidedAt: NOW },
      { hostname: "account.staging.barrels.gd", protocol: "https:" },
      NOW
    );
    expect(cookie).toContain(`${CONSENT_COOKIE_STAGING}=`);
    expect(cookie).toContain("Domain=.staging.barrels.gd");
    expect(cookie).toContain("Secure");
  });

  it("is host-only elsewhere, and not Secure on plain http", () => {
    const cookie = consentCookie(
      { choice: "accepted", decidedAt: NOW },
      { hostname: "localhost", protocol: "http:" },
      NOW
    );
    expect(cookie).not.toContain("Domain=");
    expect(cookie).not.toContain("Secure");
    expect(cookie).toContain("Path=/");
    expect(cookie).toContain("SameSite=Lax");
  });

  it("never outlives the six months of the choice it carries", () => {
    const cookie = consentCookie(
      { choice: "accepted", decidedAt: NOW - 182 * DAY },
      { hostname: "barrels.gd", protocol: "https:" },
      NOW
    );
    expect(cookie).toContain(`Max-Age=${24 * 60 * 60};`);
  });

  it.each([
    ["nothing", null],
    ["an empty value", ""],
    ["another version", `${CONSENT_VERSION + 1}.accepted.${NOW}`],
    ["an unknown choice", `${CONSENT_VERSION}.maybe.${NOW}`],
    ["extra fields", `${CONSENT_VERSION}.accepted.${NOW}.user-7`],
    ["a time in the future", `${CONSENT_VERSION}.accepted.${NOW + 1}`],
    [
      "a choice six months old",
      `${CONSENT_VERSION}.accepted.${NOW - CONSENT_MAX_AGE_MS}`,
    ],
    ["a time that is not a number", `${CONSENT_VERSION}.accepted.soon`],
  ])("ignores %s", (_label, value) => {
    expect(parseConsentCookie(value, NOW)).toBeNull();
  });

  it("still counts on the last day", () => {
    const decidedAt = NOW - CONSENT_MAX_AGE_MS + 1;
    expect(
      parseConsentCookie(`${CONSENT_VERSION}.declined.${decidedAt}`, NOW)
    ).toEqual({ choice: "declined", decidedAt });
  });

  it("reads every value of a repeated name", () => {
    expect(
      cookieValues("a=1; barrels_consent=x; b=2;barrels_consent=y", "a")
    ).toEqual(["1"]);
    expect(
      cookieValues(
        "a=1; barrels_consent=x; b=2;barrels_consent=y",
        CONSENT_COOKIE
      )
    ).toEqual(["x", "y"]);
    expect(cookieValues("", CONSENT_COOKIE)).toEqual([]);
    // The staging name is not read as the production one.
    expect(cookieValues("barrels_consent_staging=x", CONSENT_COOKIE)).toEqual(
      []
    );
  });
});

describe("the local fallback", () => {
  it("keeps the key and format the apps and barrels.gd already store", () => {
    expect(CONSENT_LOCAL_KEY).toBe(CONSENT_KEY);
    expect(CONSENT_MAX_AGE_MS).toBe(CONSENT_MS);
    const raw = serializeLocalConsent({ choice: "declined", decidedAt: NOW });
    expect(JSON.parse(raw)).toEqual({
      value: "declined",
      expires: NOW + CONSENT_MAX_AGE_MS,
    });
    expect(parseLocalConsent(raw, NOW)).toEqual({
      choice: "declined",
      decidedAt: NOW,
    });
  });

  it.each([
    ["nothing", null],
    ["text that is not JSON", "accepted"],
    ["a bare value", '"accepted"'],
    ["an unknown choice", JSON.stringify({ value: "yes", expires: NOW + DAY })],
    ["no expiry", JSON.stringify({ value: "accepted" })],
    ["an expired choice", JSON.stringify({ value: "accepted", expires: NOW })],
    [
      "an expiry further off than six months",
      JSON.stringify({
        value: "accepted",
        expires: NOW + CONSENT_MAX_AGE_MS + 1,
      }),
    ],
  ])("ignores %s", (_label, raw) => {
    expect(parseLocalConsent(raw, NOW)).toBeNull();
  });
});

describe("the choice in force", () => {
  const local = (choice: "accepted" | "declined", decidedAt: number) =>
    serializeLocalConsent({ choice, decidedAt });
  const cookie = (choice: "accepted" | "declined", decidedAt: number) =>
    `${CONSENT_COOKIE}=${serializeConsent({ choice, decidedAt })}`;

  it("is nothing until a choice is made", () => {
    expect(
      resolveConsent({ cookies: "", hostname: "barrels.gd", local: null }, NOW)
    ).toBeNull();
  });

  it("honours a choice made on another Barrels site", () => {
    expect(
      resolveConsent(
        {
          cookies: `theme=dark; ${cookie("accepted", NOW - DAY)}`,
          hostname: "account.barrels.gd",
          local: null,
        },
        NOW
      )
    ).toEqual({ choice: "accepted", decidedAt: NOW - DAY });
  });

  it("falls back to this site's local key when the cookie is gone", () => {
    expect(
      resolveConsent(
        {
          cookies: "",
          hostname: "account.barrels.gd",
          local: local("declined", NOW - DAY),
        },
        NOW
      )?.choice
    ).toBe("declined");
  });

  it("lets a later withdrawal elsewhere beat an older local Accept", () => {
    expect(
      resolveConsent(
        {
          cookies: cookie("declined", NOW - DAY),
          hostname: "bookings.barrels.gd",
          local: local("accepted", NOW - 2 * DAY),
        },
        NOW
      )?.choice
    ).toBe("declined");
    expect(
      resolveConsent(
        {
          cookies: cookie("accepted", NOW - 2 * DAY),
          hostname: "bookings.barrels.gd",
          local: local("declined", NOW - DAY),
        },
        NOW
      )?.choice
    ).toBe("declined");
  });

  it("reads Decline when two choices carry the same time", () => {
    expect(
      resolveConsent(
        {
          cookies: `${cookie("accepted", NOW - DAY)}; ${cookie("declined", NOW - DAY)}`,
          hostname: "barrels.gd",
          local: null,
        },
        NOW
      )?.choice
    ).toBe("declined");
  });

  it("does not read the production cookie on staging, or the reverse", () => {
    const production = cookie("accepted", NOW - DAY);
    expect(
      resolveConsent(
        {
          cookies: production,
          hostname: "auth.staging.barrels.gd",
          local: null,
        },
        NOW
      )
    ).toBeNull();
    const staging = `${CONSENT_COOKIE_STAGING}=${serializeConsent({ choice: "accepted", decidedAt: NOW - DAY })}`;
    expect(
      resolveConsent(
        { cookies: staging, hostname: "auth.barrels.gd", local: null },
        NOW
      )
    ).toBeNull();
    expect(
      resolveConsent(
        { cookies: staging, hostname: "auth.staging.barrels.gd", local: null },
        NOW
      )?.choice
    ).toBe("accepted");
  });

  it("asks again after six months", () => {
    const stored = {
      cookies: cookie("accepted", NOW - CONSENT_MAX_AGE_MS),
      hostname: "barrels.gd",
      local: local("accepted", NOW - CONSENT_MAX_AGE_MS),
    };
    expect(resolveConsent(stored, NOW)).toBeNull();
    expect(resolveConsent(stored, NOW - 1)?.choice).toBe("accepted");
  });
});

describe("a forged or damaged cookie", () => {
  const read = (cookies: string, local: string | null = null) =>
    resolveConsent({ cookies, hostname: "bookings.barrels.gd", local }, NOW)
      ?.choice ?? null;
  const valid = (choice: "accepted" | "declined", decidedAt: number) =>
    `${CONSENT_COOKIE}=${serializeConsent({ choice, decidedAt })}`;

  it.each([
    ["another version", `${CONSENT_VERSION + 1}.accepted.${NOW - DAY}`],
    ["version zero", `0.accepted.${NOW - DAY}`],
    ["an unknown choice", `${CONSENT_VERSION}.granted.${NOW - DAY}`],
    ["a choice in capitals", `${CONSENT_VERSION}.ACCEPTED.${NOW - DAY}`],
    ["a time in the future", `${CONSENT_VERSION}.accepted.${NOW + DAY}`],
    ["a time far in the future", `${CONSENT_VERSION}.accepted.999999999999999`],
    [
      "a time with too many digits",
      `${CONSENT_VERSION}.accepted.${"9".repeat(16)}`,
    ],
    ["a negative time", `${CONSENT_VERSION}.accepted.-1`],
    ["a time older than six months", `${CONSENT_VERSION}.accepted.1`],
    ["an oversized value", `${CONSENT_VERSION}.accepted.${"1".repeat(10_000)}`],
    [
      "an oversized tail",
      `${CONSENT_VERSION}.accepted.${NOW - DAY}${"x".repeat(10_000)}`,
    ],
    ["a bare word", "accepted"],
    [
      "a JSON record",
      JSON.stringify({ value: "accepted", expires: NOW + DAY }),
    ],
    [
      "a percent-encoded value",
      encodeURIComponent(`${CONSENT_VERSION}.accepted.${NOW - DAY}`).replaceAll(
        ".",
        "%2E"
      ),
    ],
    ["leading text", `x${CONSENT_VERSION}.accepted.${NOW - DAY}`],
  ])("never reads %s as Accept", (_label, value) => {
    expect(read(`${CONSENT_COOKIE}=${value}`)).toBeNull();
    expect(parseConsentCookie(value, NOW)).toBeNull();
  });

  it("ignores a damaged duplicate and keeps the well-formed choice", () => {
    const damaged = `${CONSENT_COOKIE}=${CONSENT_VERSION}.accepted.${NOW + DAY}`;
    expect(read(`${damaged}; ${valid("declined", NOW - DAY)}`)).toBe(
      "declined"
    );
    expect(read(`${valid("declined", NOW - DAY)}; ${damaged}`)).toBe(
      "declined"
    );
  });

  it("takes the newest of two well-formed duplicates, in either order", () => {
    const older = valid("accepted", NOW - 2 * DAY);
    const newer = valid("declined", NOW - DAY);
    expect(read(`${older}; ${newer}`)).toBe("declined");
    expect(read(`${newer}; ${older}`)).toBe("declined");
    const olderDecline = valid("declined", NOW - 2 * DAY);
    const newerAccept = valid("accepted", NOW - DAY);
    expect(read(`${olderDecline}; ${newerAccept}`)).toBe("accepted");
  });

  it("does not let a damaged cookie erase this site's local Decline", () => {
    const local = serializeLocalConsent({
      choice: "declined",
      decidedAt: NOW - DAY,
    });
    expect(
      read(`${CONSENT_COOKIE}=${CONSENT_VERSION}.accepted.${NOW + 1}`, local)
    ).toBe("declined");
  });

  it("is not read from a cookie of a similar name", () => {
    const value = serializeConsent({
      choice: "accepted",
      decidedAt: NOW - DAY,
    });
    expect(read(`x${CONSENT_COOKIE}=${value}`)).toBeNull();
    expect(read(`${CONSENT_COOKIE}x=${value}`)).toBeNull();
    expect(read(`${CONSENT_COOKIE_STAGING}=${value}`)).toBeNull();
  });
});

describe("browser signals", () => {
  it("counts Global Privacy Control and Do Not Track as Decline", () => {
    expect(signalsDecline({ globalPrivacyControl: true })).toBe(true);
    expect(signalsDecline({ doNotTrack: "1" })).toBe(true);
    // Old Firefox said "yes"; old Safari and Microsoft browsers used other names.
    expect(signalsDecline({ doNotTrack: "yes" })).toBe(true);
    expect(signalsDecline({ windowDoNotTrack: "1" })).toBe(true);
    expect(signalsDecline({ msDoNotTrack: "1" })).toBe(true);
    expect(signalsDecline({ doNotTrack: "unspecified" })).toBe(false);
    expect(signalsDecline({ windowDoNotTrack: "0", msDoNotTrack: "0" })).toBe(
      false
    );
    expect(signalsDecline({ globalPrivacyControl: false })).toBe(false);
    expect(signalsDecline({ doNotTrack: "0" })).toBe(false);
    expect(signalsDecline({ doNotTrack: null })).toBe(false);
    expect(signalsDecline({})).toBe(false);
  });

  it("overrides a saved Accept and never becomes one", () => {
    expect(effectiveConsent("accepted", true)).toBe("declined");
    expect(effectiveConsent(null, true)).toBe("declined");
    expect(effectiveConsent("accepted", false)).toBe("accepted");
    expect(effectiveConsent("declined", false)).toBe("declined");
    expect(effectiveConsent(null, false)).toBeNull();
  });
});

describe("the starting point by country (#3995)", () => {
  it.each(["DE", "fr", "GB", "IE", "ES"])("starts denied in %s", (country) => {
    expect(defaultConsentForCountry(country)).toBe("declined");
  });

  it.each(["GD", "US", "TT", "jm"])("starts accepted in %s", (country) => {
    expect(defaultConsentForCountry(country)).toBe("accepted");
  });

  it.each([null, undefined, "", "XX", "T1", "GBR"])(
    "starts denied when the country cannot be told (%s)",
    (country) => {
      expect(defaultConsentForCountry(country)).toBe("declined");
    }
  );

  it("covers the EEA, the UK, Gibraltar and the Crown dependencies", () => {
    expect(OPT_IN_COUNTRIES.size).toBe(43);
    for (const code of [
      "AX",
      "GF",
      "GP",
      "MF",
      "MQ",
      "RE",
      "YT",
      "IS",
      "LI",
      "NO",
      "SJ",
      "GI",
      "GG",
      "IM",
      "JE",
    ])
      expect(defaultConsentForCountry(code)).toBe("declined");
  });
});

describe("purposes and cookieless counting (#3995)", () => {
  it("has analytics, marketing and personalisation, all following the one choice", () => {
    expect(CONSENT_PURPOSES).toEqual([
      "analytics",
      "marketing",
      "personalisation",
    ]);
    for (const purpose of CONSENT_PURPOSES) {
      expect(purposeAllowed(purpose, "accepted")).toBe(true);
      expect(purposeAllowed(purpose, "declined")).toBe(false);
      expect(purposeAllowed(purpose, null)).toBe(false);
    }
  });

  it("always allows cookieless counting", () => {
    expect(cookielessCountingAllowed()).toBe(true);
  });
});

describe("a Decline does not lapse", () => {
  const later = NOW + 5 * CONSENT_MAX_AGE_MS;

  it("is still read from the local key years later", () => {
    expect(
      parseLocalConsent(
        serializeLocalConsent({ choice: "declined", decidedAt: NOW }),
        later
      )
    ).toEqual({ choice: "declined", decidedAt: NOW });
  });

  it("asks the browser to keep its cookie as long as it will", () => {
    expect(
      consentCookie(
        { choice: "declined", decidedAt: NOW },
        { hostname: "events.barrels.gd", protocol: "https:" },
        NOW
      )
    ).toContain(`Max-Age=${DECLINE_COOKIE_MAX_AGE_MS / 1000}`);
  });
});
