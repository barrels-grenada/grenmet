/**
 * The CAP check answers in the API's words ("info[1].expires is in the past").
 * A forecaster reads these instead. The API's text stays as it is
 * (src/cap/validation.py, levels.py and service.py write it): add a line here
 * when it gains a message. An unknown message is shown without its field path.
 */

import { grenadaTime } from "@/lib/desk/board-time";

const PART = /^info\[(\d+)\]/u;
const AREA = /^\.area\[(\d+)\]/u;
/** What is left of the path: ".expires ", ": " or " ". */
const FIELD = /^(?:\.[\w:-]+)?:?\s*/u;
const GRENADA_BEHIND_UTC = 4;
const HOURS = 24;

/** Publishing ends the old warning at once, and this Update starts later. */
const GAP =
  /^The warning it replaces ends when this Update is published\. Until (\S+) /u;

type Words = string | ((match: RegExpExecArray) => string);

const REDRAW = "is not valid. Draw it again.";
const OFF_THE_MAP =
  "The area has a point that is not on the map. Draw it again.";

/** Matched on the message without "info[n]" and "area[n]". */
const WORDS: readonly (readonly [RegExp, Words])[] = [
  [/^identifier is required/u, "The warning has no identifier."],
  [/^sender is required/u, "The sender is missing."],
  [/^sent is required/u, "The sent time is missing."],
  [
    /^restriction is required/u,
    "Say who may see this warning: its scope is Restricted.",
  ],
  [
    /^addresses are required/u,
    "Say who this warning is for: its scope is Private.",
  ],
  [
    /^references are required/u,
    "Choose the earlier warning that this one is about.",
  ],
  [
    /^an Alert takes no references/u,
    "A new warning cannot refer to an earlier one. Start an update of that warning instead.",
  ],
  [
    /^(?:references\[\d+\]\.)?(?:identifier|sender) must follow/u,
    "The identifier or the sender has a character that CAP does not allow: a space, a comma, < or &.",
  ],
  [/^at least one info block/u, "The warning has no text yet."],
  [/^\.category is required/u, "Choose a category."],
  [/^\.event is required/u, "Choose the event."],
  [/^\.headline is required/u, "Write the headline."],
  [/^\.description is required/u, "Write the description."],
  [/^\.onset must be/u, "The onset is before the effective time."],
  [/^\.expires must be after onset/u, "The expiry must be after the onset."],
  [
    /^\.expires must be after effective/u,
    "The expiry must be after the effective time.",
  ],
  [/^\.expires is in the past/u, "The expiry time has passed."],
  [
    /^\.expires is required/u,
    "Set the expiry time: an Actual warning needs one.",
  ],
  [/^ needs an area/u, "Add an area: an Actual public warning needs one."],
  [/^ has no area blocks/u, "No area chosen."],
  [/^ has no GMS product/u, "No product chosen: Outlook, Watch or Warning."],
  [
    /^\.GMS:product /u,
    "The product is not known. Choose Outlook, Watch or Warning.",
  ],
  [/^: an Outlook has no colour/u, "An Outlook has no colour. Remove it."],
  [
    /^: choose a colour for this (\w+)/u,
    ([, product]) => `Choose a colour for this ${product}.`,
  ],
  [/^\.awareness_level /u, "The colour is not valid. Choose it again."],
  [
    /^: (\w+) requires severity (\w+), not (\w+)/u,
    ([, colour, right, wrong]) =>
      `${colour} goes with severity ${right}, not ${wrong}.`,
  ],
  [/^\.GMS:sectors may be/u, "The affected sectors are set more than once."],
  [
    /^\.GMS:sectors has unknown/u,
    "Some affected sectors are not known. Choose them again.",
  ],
  [/^ source bulletin /u, "The link to the source bulletin is not valid."],
  [/^\.area_desc is required/u, "Give the area a name."],
  [/^\.ceiling must be/u, "The ceiling must be above the altitude."],
  [/^\.geometry is /u, `The shape of the area ${REDRAW}`],
  [/^ (?:polygon|geometry) has a coordinate outside/u, OFF_THE_MAP],
  [/^ circle centre is outside/u, OFF_THE_MAP],
  [/^ circle needs a centre/u, "The circle has no centre. Draw it again."],
  [/^ circle radius/u, `The size of the circle ${REDRAW}`],
  [
    GAP,
    ([, start]) =>
      `The warning it replaces ends when you publish. Until ${grenadaTime(start)} neither of them is in effect.`,
  ],
  [
    /^A warning with the same event, headline and areas \(.*\) was published at (\d\d):(\d\d) UTC/u,
    ([, hour, minute]) => {
      const local = (Number(hour) + HOURS - GRENADA_BEHIND_UTC) % HOURS;
      return `A warning with the same event, headline and areas was published at ${String(local).padStart(2, "0")}:${minute} AST. Issue an update of it instead, unless this is a separate hazard.`;
    },
  ],
];

const capitalised = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1);

function translate(rest: string): string {
  for (const [pattern, words] of WORDS) {
    const match = pattern.exec(rest);
    if (match) return typeof words === "string" ? words : words(match);
  }
  return "";
}

function inWords(message: string, manyParts: boolean): string {
  const part = PART.exec(message);
  if (!part) return translate(message) || message;
  let rest = message.slice(part[0].length);
  const places = manyParts ? [`part ${part[1]}`] : [];
  const area = AREA.exec(rest);
  if (area) {
    rest = rest.slice(area[0].length);
    places.push(`area ${area[1]}`);
  }
  const words = translate(rest) || capitalised(rest.replace(FIELD, ""));
  return places.length > 0 ? `${words} (${places.join(", ")})` : words;
}

/** The check's messages for a forecaster, each once. The part is named only when there are several. */
export function checkWords(messages: readonly string[]): string[] {
  const manyParts = messages.some((text) => Number(PART.exec(text)?.[1]) > 1);
  return [...new Set(messages.map((text) => inWords(text, manyParts)))];
}

/** Of the check's messages, the one that an emergency publish shows too. */
export function gapNotice(messages: readonly string[]): string | null {
  const found = messages.find((text) => GAP.test(text));
  return found ? translate(found) : null;
}
