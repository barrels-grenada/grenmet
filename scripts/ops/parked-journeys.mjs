// Journeys of parked products warn and do not stop a release (#1634).
// parked-journeys.json is the one list. The staging reporter
// (tests/staging/safe-list-reporter.ts) applies it to a run and
// release-readiness.mjs applies it again to the run's log. Every doubt means
// blocking: a list that cannot be read, or that holds one bad entry, parks
// nothing.

export const PARKED_FILE = "scripts/ops/parked-journeys.json";

/** The label of a failed parked journey in the log, summary and report. */
export const PARKED_WARNING = "warning, parked product";

const SPEC_NAME = /^[a-z0-9-]+(?:\.signed-in)?\.spec\.ts$/u;
// Only these parked products may be parked: a spec is named `<product>-...`.
const PARKED_PRODUCTS = [
  "bookings",
  "events",
  "games",
  "printix",
  "salesbus",
  "shopkeeper",
];

/** True for a journey of a product that may be parked. */
export function mayBeParked(spec) {
  return PARKED_PRODUCTS.some((product) => spec.startsWith(`${product}-`));
}

/**
 * The parked entries in the list's text. Empty (everything blocks) for a
 * parse error, anything but a list, or any entry that has no reason, is not a
 * parked product's journey, or fails `exists`.
 */
export function parkedEntries(text, exists = () => true) {
  let list;
  try {
    list = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  const valid = list.every(
    (entry) =>
      typeof entry?.spec === "string" &&
      SPEC_NAME.test(entry.spec) &&
      typeof entry.reason === "string" &&
      entry.reason.trim() !== "" &&
      mayBeParked(entry.spec) &&
      exists(entry.spec)
  );
  return valid ? list : [];
}

export function parkedSpecs(text, exists) {
  return new Set(parkedEntries(text, exists).map(({ spec }) => spec));
}

/**
 * What parking changes in a finished run. `tests` is every planned test as
 * { title, spec, ran, outcome }. `warned` names the parked journeys that did
 * not pass. `status` turns a failed run into a passed one only when those are
 * the whole cause: no run-level error, and every other journey ran and is good.
 */
export function judgeRun({ status, runError, failOnFlaky, tests, parked }) {
  const bad = (test) =>
    test.outcome === "unexpected" || (failOnFlaky && test.outcome === "flaky");
  const warned = tests
    .filter((test) => parked.has(test.spec))
    .filter((test) => bad(test) || (!test.ran && status === "failed"))
    .map((test) => test.title);
  const onlyParked =
    status === "failed" &&
    !runError &&
    warned.length > 0 &&
    tests
      .filter((test) => !parked.has(test.spec))
      .every((test) => test.ran && !bad(test));
  return { status: onlyParked ? "passed" : status, warned };
}
