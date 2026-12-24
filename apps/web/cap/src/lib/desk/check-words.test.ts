import { describe, expect, it } from "vitest";
import { checkWords } from "@/lib/desk/check-words";
import { describeDeskError } from "@/lib/desk/errors";

// Every message of the CAP check (src/cap/validation.py, levels.py, service.py).
const API_MESSAGES = [
  "identifier is required",
  "sender is required",
  "sent is required",
  "restriction is required when scope is Restricted",
  "addresses are required when scope is Private",
  "references are required for Update, Cancel, Ack, and Error",
  "an Alert takes no references: use an Update or a Cancel",
  "identifier must follow the CAP character rules: no spaces, commas, < or &",
  "references[1].sender must follow the CAP character rules: no spaces, commas, < or &",
  "at least one info block is required",
  "info[1].category is required",
  "info[1].event is required",
  "info[1].headline is required",
  "info[1].description is required",
  "info[1].onset must be on or after effective",
  "info[1].expires must be after onset",
  "info[1].expires must be after effective",
  "info[1].expires is in the past",
  "info[1].expires is required for an Actual warning",
  "info[1] needs an area for an Actual public warning",
  "info[1] has no area blocks",
  "info[1] has no GMS product (Outlook, Watch, Warning)",
  "info[1].GMS:product 'Bulletin' is not a product",
  "info[1]: an Outlook has no colour yet; remove the colour",
  "info[1]: choose a colour for this Watch",
  "info[1].awareness_level '9; pink; Odd' is not valid",
  "info[1]: Orange requires severity Severe, not Minor",
  "info[1].GMS:sectors may be set only once",
  "info[1].GMS:sectors has unknown sectors: moon",
  "info[1] source bulletin requires kind, ID, and revision once each",
  "info[1] source bulletin ID must be a UUID",
  "info[1].area[2].area_desc is required",
  "info[1].area[2].ceiling must be above altitude",
  "info[1].area[2].geometry is malformed: bad type",
  "info[1].area[2].geometry is invalid: Self-intersection[1 2]",
  "info[1].area[2] polygon has a coordinate outside latitude ±90 or longitude ±180",
  "info[1].area[2] circle needs a centre latitude and longitude",
  "info[1].area[2] circle centre is outside latitude ±90 or longitude ±180",
  "info[1].area[2] circle radius must not be negative",
  "info[1].area[2] geometry has a coordinate outside latitude ±90 or longitude ±180",
  "The warning it replaces ends when this Update is published. Until 2026-11-01T22:00Z neither of them is in effect.",
  "A warning with the same event, headline and areas (urn:grenmet:cap:1) was published at 02:05 UTC. Issue an Update of it instead of a new warning, unless this is a separate hazard.",
];
const SENTENCE = /^[A-Z].*[.)]$/u;
const COMPUTER_WORDS =
  /info\b|area\[|is required|_|GMS:|GMS product|urn:|UTC|UUID|geometry|polygon|block/u;

describe("the check's messages in a forecaster's words", () => {
  it("shows the retired product sentence as the API wrote it", () => {
    const sentence =
      "This draft still has the retired product Advisory. Open Edit draft, choose Outlook, Watch or Warning, and save, or ask a colleague who can edit.";
    expect(checkWords([sentence])).toEqual([sentence]);
  });

  it.each(API_MESSAGES)("puts %j in words", (message) => {
    const [words] = checkWords([message]);
    expect(words).not.toMatch(COMPUTER_WORDS);
    expect(words).not.toBe(message);
    expect(words).toMatch(SENTENCE);
  });

  it("says what to do, where, and in Grenada time", () => {
    expect(
      checkWords(["info[1] has no GMS product (Outlook, Watch, Warning)"])
    ).toEqual(["No product chosen: Outlook, Watch or Warning."]);
    expect(
      checkWords([
        "info[1]: Orange requires severity Severe, not Minor",
        "info[1].area[2].area_desc is required",
      ])
    ).toEqual([
      "Orange goes with severity Severe, not Minor.",
      "Give the area a name. (area 2)",
    ]);
    expect(checkWords([API_MESSAGES.at(-1) ?? ""])[0]).toContain(
      "published at 22:05 AST"
    );
  });

  it("names the part only when a warning has several, and repeats nothing", () => {
    const one = "info[1].headline is required";
    expect(checkWords([one, one])).toEqual(["Write the headline."]);
    expect(checkWords([one, "info[2].headline is required"])).toEqual([
      "Write the headline. (part 1)",
      "Write the headline. (part 2)",
    ]);
  });

  it("shows an unknown message without its path", () => {
    expect(
      checkWords([
        "info[1].some_field: is too long",
        "info[1].area[3] looks odd",
        "Ask the office first.",
      ])
    ).toEqual(["Is too long", "Looks odd (area 3)", "Ask the office first."]);
  });

  it("uses the same words when the API refuses a step", () => {
    const refused = describeDeskError({
      data: {
        detail:
          "Validation failed: info[1]: an Outlook has no colour yet; remove the colour; info[1].headline is required",
      },
      status: 422,
    });
    expect(refused.items).toEqual([
      "An Outlook has no colour. Remove it.",
      "Write the headline.",
    ]);
  });
});
