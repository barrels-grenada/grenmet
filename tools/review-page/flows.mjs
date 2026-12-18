// Parser for an app's `review-flows.json`: the key flows a reviewer wants to
// see for a PR. Steps are goto, click, fill and expect; seeded accounts only.
//
// {
//   "app": "bookings",
//   "stagingOrigin": "https://bookings.staging.barrels.gd",
//   "flows": [
//     { "id": "storefront", "name": "Public storefront", "steps": [
//       { "action": "goto", "path": "/", "label": "Open the storefront" },
//       { "action": "expect", "selector": "main" } ] } ]
// }

const ACTIONS = new Set(["goto", "click", "fill", "expect"]);
const ID_RE = /^[a-z0-9][a-z0-9-]*$/u;

const fail = (where, message) => {
  throw new Error(`review-flows: ${where}: ${message}`);
};

const requireString = (where, object, key) => {
  if (typeof object[key] !== "string" || object[key].trim() === "")
    fail(where, `"${key}" must be a non-empty string`);
  return object[key];
};

const STEP_PARSERS = {
  click: (where, raw) => ({ selector: requireString(where, raw, "selector") }),
  expect: (where, raw) => {
    // A selector is visible (optionally with text) and/or the URL (after
    // redirects) contains a string.
    const step = {};
    if (typeof raw.selector === "string") step.selector = raw.selector;
    if (typeof raw.text === "string") step.text = raw.text;
    if (typeof raw.urlContains === "string") step.urlContains = raw.urlContains;
    if (!(step.selector || step.urlContains))
      fail(where, 'expect needs "selector" or "urlContains"');
    return step;
  },
  fill: (where, raw) => {
    const selector = requireString(where, raw, "selector");
    if (typeof raw.value !== "string") fail(where, '"value" must be a string');
    return { selector, value: raw.value };
  },
  goto: (where, raw) => {
    const path = requireString(where, raw, "path");
    if (!path.startsWith("/")) fail(where, '"path" must start with "/"');
    return { path };
  },
};

function parseStep(where, raw) {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw))
    fail(where, "a step must be an object");
  const action = requireString(where, raw, "action");
  if (!ACTIONS.has(action))
    fail(where, `unknown action "${action}" (use goto, click, fill or expect)`);
  return {
    action,
    label: typeof raw.label === "string" && raw.label ? raw.label : undefined,
    ...STEP_PARSERS[action](where, raw),
  };
}

/** Validates a parsed review-flows.json and returns a normalised copy. */
export function parseFlowFile(json) {
  if (json === null || typeof json !== "object")
    fail("file", "must be a JSON object");
  const app = requireString("file", json, "app");
  if (!ID_RE.test(app)) fail("file", `"app" "${app}" must be lowercase kebab`);
  if (!Array.isArray(json.flows) || json.flows.length === 0)
    fail(app, '"flows" must be a non-empty array');
  const seen = new Set();
  const flows = json.flows.map((raw, index) => {
    const where = `${app} flow ${index + 1}`;
    if (raw === null || typeof raw !== "object")
      fail(where, "must be an object");
    const id = requireString(where, raw, "id");
    if (!ID_RE.test(id)) fail(where, `"id" "${id}" must be lowercase kebab`);
    if (seen.has(id)) fail(where, `duplicate id "${id}"`);
    seen.add(id);
    if (!Array.isArray(raw.steps) || raw.steps.length === 0)
      fail(where, '"steps" must be a non-empty array');
    const steps = raw.steps.map((step, i) =>
      parseStep(`${where} step ${i + 1}`, step)
    );
    if (steps[0].action !== "goto") fail(where, "the first step must be goto");
    return { id, name: requireString(where, raw, "name"), steps };
  });
  return {
    app,
    flows,
    stagingOrigin:
      typeof json.stagingOrigin === "string" ? json.stagingOrigin : undefined,
  };
}

/** A short human label for a step, used when the file gives none. */
export function stepLabel(step) {
  if (step.label) return step.label;
  if (step.action === "goto") return `Open ${step.path}`;
  if (step.action === "click") return `Click ${step.selector}`;
  if (step.action === "fill") return `Fill ${step.selector}`;
  return `Check ${step.selector ?? step.urlContains}`;
}
