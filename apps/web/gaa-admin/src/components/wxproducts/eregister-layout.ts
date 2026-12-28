// Column layout of the register, copied from the top part of the paper
// register (columns 1 to 65): one table per section, each column with its paper
// name, its WMO code and its paper column number. `fixed` columns are the
// group indicator digits printed on the form; they are shown greyed and never
// keyed or stored. Every column has an upper and a lower cell.

export interface FieldColumn {
  code: string;
  /**
   * The lower cell is calculated from other entries (visibility code from
   * kilometres, dew point and relative humidity from the wet bulb): shown
   * greyed and never keyed.
   */
  computed?: boolean;
  id: string;
  key: string;
  kind: "field";
  label: string;
  /** Read-only reading below an entry in the upper cell. */
  lowerReadingLabel?: string;
  /** Paper column number. */
  no?: number;
  /** One cell holding two stored fields: Date-Time "YYGG", Past Weather "W1W2". */
  parts?: { keys: readonly [string, string]; length: number; width: number };
  /**
   * One stored value shown as two cells, like the paper's "Indicator and sign
   * 1Sn" beside the 3-digit temperature: `sign` holds the printed indicator
   * plus the sign digit ("10"), `digits` holds the rest. The form prints the
   * indicator and takes the sign digit alone.
   */
  signed?: {
    prefix: string;
    role: "digits" | "sign";
    /** The digits the sign can be, shown as the sign cell placeholder. */
    example?: string;
  };
  /** A slightly wider cell for longer entries (barometer 1013.2). */
  size?: "md";
  /**
   * The upper cell is an entry for another field (Gust above Wind Speed).
   * `fallback` shows the reading decoded from the lower code while the entry is
   * empty (rows saved before kilometres were typed).
   */
  upper?: {
    code: string;
    fallback?: boolean;
    key: string;
    label: string;
    maxLength?: number;
  };
  /** Header name of the upper layer when it differs (Wet Bulb over Dew Point). */
  upperLabel?: string;
  wide?: boolean;
  /** Holds words or several groups, so spaces belong in its lower box. */
  words?: boolean;
}

export interface FixedColumn {
  id: string;
  kind: "fixed";
  no?: number;
  text: string;
}

export type RegisterColumn = FixedColumn | FieldColumn;

export interface RegisterGroup {
  columns: readonly RegisterColumn[];
  title: string;
}

let fixedCount = 0;
const fixed = (text: string, no?: number): FixedColumn => ({
  id: `ind-${fixedCount++}`,
  kind: "fixed",
  no,
  text,
});
const field = (
  key: string,
  label: string,
  code: string,
  extra: Partial<Omit<FieldColumn, "code" | "key" | "kind" | "label">> = {}
): FieldColumn => ({
  code,
  id: extra.signed ? `${key}:${extra.signed.role}` : key,
  key,
  kind: "field",
  label,
  ...extra,
});

/** Indicator and sign (`1Sn`, `2Sn`, `5j1`) beside its value, two cells. */
const signedPair = (
  key: string,
  prefix: string,
  signCode: string,
  label: string,
  code: string,
  numbers: [number, number],
  extra: Partial<FieldColumn> = {},
  example = "0"
): FieldColumn[] => [
  field(key, "Ind. & Sign", signCode, {
    no: numbers[0],
    signed: { prefix, role: "sign", example },
    computed: prefix !== "5",
  }),
  field(key, label, code, {
    no: numbers[1],
    signed: { prefix, role: "digits" },
    ...extra,
  }),
];

/** The sign of a temperature is printed (10, 20); that of group 5 is keyed. */
function printedSign(column: FieldColumn): boolean {
  return column.signed !== undefined && column.signed.prefix !== "5";
}

const MINUS = "1";
const CALCULATED_TEMPERATURE = "dew_point";

const layer = (n: number, first: number): RegisterColumn[] => [
  fixed("8", first),
  field(`s3_layer${n}_amount`, "Amt of Layer", "Ns", { no: first + 1 }),
  field(`s3_layer${n}_form`, "Form of Layer", "C", { no: first + 2 }),
  field(
    `s3_layer${n}_height`,
    n === 1 ? "Height of Lowest Layer" : "Height Next Higher Layer",
    "hshs",
    { no: first + 3 }
  ),
];

export const SECTION_0: RegisterGroup = {
  title: "SECTION 0 · IDENTIFICATION",
  columns: [
    field("report_type", "Report Indicator", "MiMiMjMj", { no: 1 }),
    field("date_time", "Date-Time GMT", "YYGG", {
      no: 2,
      parts: { keys: ["day", "time_utc"], length: 4, width: 2 },
    }),
    field("wind_indicator", "Wind Indicator", "iw", { no: 3 }),
    field("station_id", "Station Number", "IIiii", { no: 4 }),
  ],
};

export const SECTION_1: RegisterGroup = {
  title: "SECTION 1 · GLOBAL DATA",
  columns: [
    field("precip_indicator", "6-Group Indicator", "iR", { no: 5 }),
    field("station_wx_indicator", "7-Group Indicator", "ix", { no: 6 }),
    field("cloud_base", "Lowest Cloud Height", "h", { no: 7 }),
    field("visibility", "Visibility", "(VV) VV", {
      computed: true,
      no: 8,
      upper: {
        code: "km",
        fallback: true,
        key: "visibility_km",
        label: "Visibility (km)",
        maxLength: 6,
      },
      upperLabel: "Visibility km",
    }),
    field("total_cloud", "Total Cloud", "N", { no: 9 }),
    field("wind_dir", "Wind Direction", "(ddd) dd", { no: 10 }),
    field("wind_speed", "Wind Speed", "(fmfm) ff", {
      no: 11,
      upper: { code: "fmfm", key: "wind_gust", label: "Gust" },
    }),
    ...signedPair("air_temp", "1", "1Sn", "Air Temperature", "TTT", [12, 13]),
    ...signedPair(
      "dew_point",
      "2",
      "2Sn",
      "Dew Point",
      "(T'dT'd) TdTdTd",
      [14, 15],
      {
        computed: true,
        upper: { code: "T'dT'd", key: "wet_bulb", label: "Wet Bulb" },
        upperLabel: "Wet Bulb",
      }
    ),
    field("relative_humidity", "R.H.", "(e) UUU", {
      computed: true,
      no: 16,
      upperLabel: "V.P.",
    }),
    // QFE and QNH over columns 19 and 21 use the barometer and station settings.
    field("barometer_reading", "Barometer as Read", "Bar.", {
      lowerReadingLabel: "Total Corr.",
      no: 17,
      size: "md",
    }),
    fixed("3", 18),
    field("station_pressure", "Station Pressure", "P0P0P0P0", {
      no: 19,
      upperLabel: "QFE",
    }),
    fixed("4", 20),
    field("msl_pressure", "MSL Pressure", "PPPP", {
      no: 21,
      upperLabel: "QNH",
    }),
    fixed("6", 22),
    field("precip_amount", "Rainfall since Last Report", "RRR", { no: 23 }),
    field("precip_period", "6-hr Periods", "tR", { no: 24 }),
    fixed("7", 25),
    field("present_wx", "Present Weather", "ww", { no: 26 }),
    field("past_wx_1", "Past Weather", "W1W2", {
      no: 27,
      parts: { keys: ["past_wx_1", "past_wx_2"], length: 2, width: 1 },
    }),
    fixed("8", 28),
    field("low_cloud_amount", "Amount CL/CM", "Nh", { no: 29 }),
    field("low_cloud_type", "CL Clouds", "CL", { no: 30 }),
    field("mid_cloud_type", "CM Clouds", "CM", { no: 31 }),
    field("high_cloud_type", "CH Clouds", "CH", { no: 32 }),
  ],
};

export const SECTION_3: RegisterGroup = {
  title: "SECTION 3 · REGIONAL / NATIONAL DATA",
  columns: [
    fixed("333", 33),
    fixed("0", 34),
    field("s3_state_of_sky", "State of Sky", "Cs", { no: 35 }),
    field("s3_cloud_dir_low", "CL Direction", "DL", { no: 36 }),
    field("s3_cloud_dir_mid", "CM Direction", "DM", { no: 37 }),
    field("s3_cloud_dir_high", "CH Direction", "DH", { no: 38 }),
    ...signedPair(
      "s3_max_temp",
      "1",
      "1Sn",
      "Maximum Temperature",
      "TxTxTx",
      [39, 40]
    ),
    ...signedPair(
      "s3_min_temp",
      "2",
      "2Sn",
      "Minimum Temperature",
      "TnTnTn",
      [41, 42]
    ),
    ...signedPair(
      "s3_baro_change_24h",
      "5",
      "5j1",
      "24-hour Barometric Change",
      "P24P24P24",
      [43, 44],
      {},
      // The register keys j1 as 8 (rise or zero, group 58) or 9 (fall, 59). There is
      // no usual one, so the hint names both.
      "8/9"
    ),
    fixed("7", 45),
    field("s3_rainfall_24h", "24-hour Rainfall", "R24R24R24R24", { no: 46 }),
    ...layer(1, 47),
    ...layer(2, 51),
    ...layer(3, 55),
    ...layer(4, 59),
    field("s3_special_phenomena", "Special Phenomena", "9SpSpspsp", {
      no: 63,
      size: "md",
      words: true,
      upperLabel: "Rain timing",
      upper: {
        key: "s3_group_909",
        label: "Precipitation Timing & Duration",
        code: "909Rtdc",
        // As long as the register takes: a group with a digit too many is refused.
        maxLength: 8,
      },
    }),
    field("s3_remarks", "Remarks", "plain language, regional and national", {
      no: 64,
      wide: true,
      words: true,
    }),
    field("observer_initials", "Observer", "Initial", {
      no: 65,
      words: true,
    }),
  ],
};

/**
 * The TIME MARKS line of the paper register: the instrument charts marked at
 * the observation (anemograph, barograph, rain recorder, thermo-hygrograph).
 */
export const TIME_MARKS = [
  { key: "time_mark_anemograph", label: "Anemograph" },
  { key: "time_mark_barograph", label: "Barograph" },
  { key: "time_mark_rain_recorder", label: "Rain recorder" },
  { key: "time_mark_thermohygrograph", label: "Thermo-hygrograph" },
] as const;

// Stacked top to bottom: Section 0, then Section 1, then Section 3.
export const REGISTER_SECTIONS: readonly RegisterGroup[] = [
  SECTION_0,
  SECTION_1,
  SECTION_3,
];

export const REGISTER_FIELDS = REGISTER_SECTIONS.flatMap((section) =>
  section.columns.flatMap((column) => (column.kind === "field" ? [column] : []))
);

/** Stored field keys behind the cells (several cells may share one key). */
export const REGISTER_KEYS = [
  ...new Set([
    ...REGISTER_FIELDS.flatMap((column) => [
      ...(column.parts ? column.parts.keys : [column.key]),
      ...(column.upper ? [column.upper.key] : []),
    ]),
    ...TIME_MARKS.map((mark) => mark.key),
  ]),
];

/** "Wind Direction (dd)": how an issue names its field. */
export const FIELD_LABELS: Record<string, string> = Object.fromEntries(
  REGISTER_FIELDS.filter((column) => column.signed?.role !== "sign").flatMap(
    (column) => {
      const name = `${column.label} (${column.code})`;
      return [
        ...(column.parts ? column.parts.keys : [column.key]).map(
          (key): [string, string] => [key, name]
        ),
        ...(column.upper
          ? [
              [
                column.upper.key,
                `${column.upper.label} (${column.upper.code})`,
              ] as [string, string],
            ]
          : []),
      ];
    }
  )
);

FIELD_LABELS.visibility_km = "Visibility in km";
FIELD_LABELS.metar_text = "METAR or SPECI as sent";
for (const mark of TIME_MARKS) {
  FIELD_LABELS[mark.key] = `Time mark: ${mark.label}`;
}

/** The stored keys a cell edits. */
export function columnKeys(column: FieldColumn): readonly string[] {
  return column.parts ? column.parts.keys : [column.key];
}

const LINE_BREAK = /\r?\n|\r/gu;
const LAST_LINE_BREAKS = /[\r\n]+$/u;
const SIGNED_DIGITS = 3;
const SIGN_GAP = " ";
const SPACE = /\s/u;
/** Slashes alone, of any length: the reading was not made. It has no sign. */
export const NOT_OBSERVED = /^\/+$/u;

/**
 * A sign and its digits as one stored value. Until the digits are complete a gap
 * keeps them apart: sign 1 with "05" is "1 05", never "105", which is a
 * temperature without a sign. The register refuses a value with a gap. A digit too
 * many stays visible and is refused as well: without a sign the gap goes before it
 * ("028 4"), or the first digit would be read as a sign that nobody entered. A
 * reading that was not made ("////") has no sign and no gap: the register takes it.
 */
function joinSigned(sign: string, digits: string): string {
  if (!sign && NOT_OBSERVED.test(digits)) return digits;
  if (!sign && digits.length > SIGNED_DIGITS) {
    return `${digits.slice(0, SIGNED_DIGITS)}${SIGN_GAP}${digits.slice(SIGNED_DIGITS)}`;
  }
  const gap = sign && digits.length < SIGNED_DIGITS ? SIGN_GAP : "";
  return `${sign}${gap}${digits}`;
}

/** Split a stored value ("0254", or "0 25" while it is keyed) into sign and digits. */
export function splitSigned(stored: string): { digits: string; lead: string } {
  if (NOT_OBSERVED.test(stored)) return { digits: stored, lead: "" };
  if (stored.charAt(SIGNED_DIGITS) === SIGN_GAP) {
    return { digits: stored.replace(SIGN_GAP, ""), lead: "" };
  }
  const lead = stored.slice(0, 1);
  if (stored.charAt(1) === SIGN_GAP) return { digits: stored.slice(2), lead };
  return stored.length > SIGNED_DIGITS
    ? { digits: stored.slice(1), lead }
    : { digits: stored, lead: "" };
}

/** What the entry box of a sign cell holds: the sign digit without the indicator. */
export function signDigit(
  column: FieldColumn,
  values: Record<string, string>
): string {
  return splitSigned(values[column.key] ?? "").lead;
}

/** Whether the cell is the sign of a temperature below zero, which can be changed. */
export function isMinusSign(
  column: FieldColumn,
  values: Record<string, string>
): boolean {
  return (
    column.signed?.role === "sign" &&
    printedSign(column) &&
    column.key !== CALCULATED_TEMPERATURE &&
    signDigit(column, values) === MINUS
  );
}

const PLUS_SIGNED = /^0(?=\d{3}$)/u;
const SIGNED_KEYS = new Set(["air_temp", "s3_max_temp", "s3_min_temp"]);

/** A temperature with sign 0 is the same reading as without a sign. */
export function sameReading(name: string, a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!SIGNED_KEYS.has(name)) return false;
  if (typeof a !== "string" || typeof b !== "string") return false;
  return a.replace(PLUS_SIGNED, "") === b.replace(PLUS_SIGNED, "");
}

/** What a cell shows: the stored text, or the part of it the cell owns. */
export function cellValue(
  column: FieldColumn,
  values: Record<string, string>
): string {
  if (column.parts) {
    return column.parts.keys.map((key) => values[key] ?? "").join("");
  }
  const stored = values[column.key] ?? "";
  if (!column.signed) return stored;
  const { digits, lead } = splitSigned(stored);
  if (column.signed.role === "digits") return digits;
  return lead ? `${column.signed.prefix}${lead}` : "";
}

interface EntryEdit {
  added: string;
  end: number;
  start: number;
}

/** The changed range in the old value and the text that replaces it. */
export function entryEdit(
  previous: string,
  next: string,
  caret: number | null = null
): EntryEdit {
  const removed = previous.length - next.length;
  // A deletion beside a repeated digit can match in two places. The caret
  // after the edit identifies which copy was removed.
  if (caret !== null && removed > 0) {
    const end = caret + removed;
    if (previous.slice(0, caret) + previous.slice(end) === next) {
      return { added: "", end, start: caret };
    }
  }
  let start = 0;
  let end = next.length;
  let previousEnd = previous.length;
  while (
    start < end &&
    start < previousEnd &&
    previous[start] === next[start]
  ) {
    start += 1;
  }
  while (
    end > start &&
    previousEnd > start &&
    previous[previousEnd - 1] === next[end - 1]
  ) {
    end -= 1;
    previousEnd -= 1;
  }
  return { added: next.slice(start, end), end: previousEnd, start };
}

/** The stored values a cell edit changes. */
export function cellUpdates(
  column: FieldColumn,
  text: string,
  values: Record<string, string>,
  edit?: EntryEdit
): [string, string][] {
  const previous =
    column.signed?.role === "sign"
      ? signDigit(column, values)
      : cellValue(column, values);
  const { added, start, end } = edit ?? entryEdit(previous, text);
  if (!column.words && SPACE.test(added)) return [];
  if (column.parts) {
    const { keys, length, width } = column.parts;
    if (SPACE.test(previous)) {
      // While repairing a legacy value, keep the surviving characters on
      // their original side of the split, even if either field is short.
      const boundary = (values[keys[0]] ?? "").length;
      const leftRemoved = Math.min(end, boundary) - Math.min(start, boundary);
      const leftKept = boundary - leftRemoved;
      let split = leftKept;
      if (start <= boundary) {
        split +=
          start < boundary && end <= boundary
            ? added.length
            : Math.min(added.length, Math.max(0, width - leftKept));
      }
      return [
        [keys[0], text.slice(0, split)],
        [keys[1], text.slice(split)],
      ];
    }
    return [
      [keys[0], text.slice(0, width)],
      [keys[1], text.slice(width, length)],
    ];
  }
  if (!column.signed) return [[column.key, text]];
  const { digits, lead } = splitSigned(values[column.key] ?? "");
  if (column.signed.role === "sign") {
    // The last digit is the sign, so "0", and "10" keyed with its indicator as on
    // paper, both work, one character at a time too.
    return [[column.key, joinSigned(text.slice(-1), digits)]];
  }
  // A printed plus cannot be cleared by hand, so it goes with its last digit, and with
  // a reading that was not made. A minus stays in its own box, or the next digits would
  // be above zero without a word.
  const unread = !text || NOT_OBSERVED.test(text);
  const kept = unread && printedSign(column) && lead !== MINUS ? "" : lead;
  return [[column.key, joinSigned(kept, text)]];
}

/**
 * Whether text put into an entry box at once (pasted or dropped) fits as a whole. A
 * box with a limit would cut it, and a cut group can be a valid one of another
 * observation. A paste replaces the text that is selected; a drop does not.
 */
export function fitsEntry(
  box: Pick<
    HTMLInputElement,
    "maxLength" | "selectionEnd" | "selectionStart" | "value"
  >,
  text: string,
  dropped = false
): boolean {
  if (box.maxLength < 0) return true;
  const replaced = dropped
    ? 0
    : (box.selectionEnd ?? 0) - (box.selectionStart ?? 0);
  // A browser drops the line breaks at the end and puts a space for every other one,
  // also for one at the start: "\n0284" would leave " 028".
  const added = text
    .replace(LAST_LINE_BREAKS, "")
    .replaceAll(LINE_BREAK, " ").length;
  return box.value.length - replaced + added <= box.maxLength;
}
