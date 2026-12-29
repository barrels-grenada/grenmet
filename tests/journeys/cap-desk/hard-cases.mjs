#!/usr/bin/env node
// Puts the made-up warnings that broke the desk before on the journeys' stack, and
// prints where to look and what must be true there.
//
//   node tests/journeys/cap-desk/hard-cases.mjs
//
// Start the stack first (.claude/skills/verify/cap.md). It publishes Actual warnings,
// so it refuses every API but the one scripts/verification/e2e-api.sh starts.
import { requireJourneyStack } from "../../kit/journey-guard.ts";

// Fixed on purpose: no setting, E2E_API_URL included, can point real warnings at
// another host.
const API = "http://127.0.0.1:8000/api/v1";
const DESK = "http://localhost:3010/desk/alerts";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const GRENADA_OFFSET = 4 * HOUR;
const DAY = 24 * HOUR;
// The seeded first superuser of a throwaway database (e2e-api.sh).
const ACCOUNT = { email: "admin@example.com", password: "changethis" };
const now = Date.now();
const at = (offset) => new Date(now + offset).toISOString();
const midnight =
  Math.ceil((now - GRENADA_OFFSET) / DAY) * DAY + GRENADA_OFFSET - now;

const part = (from, to, more = {}) => ({
  language: "en",
  categories: ["Met"],
  event: "Heavy Rainfall",
  urgency: "Expected",
  severity: "Moderate",
  certainty: "Likely",
  effective: at(from),
  expires: at(to),
  headline: "Heavy rain",
  description: "Made-up warning for a check on this machine.",
  instruction: "No action is needed.",
  areas: [
    {
      kind: "POLYGON",
      area_desc: "Grenada",
      polygons: [
        [
          [-61.8, 12.0],
          [-61.7, 12.2],
          [-61.6, 12.1],
          [-61.8, 12.0],
        ],
      ],
    },
  ],
  ...more,
});

const LONG = `Rain & wind <b>"now"</b>, señal ${"very long ".repeat(12)}end`;

const CASES = [
  {
    name: "Starts later",
    info: [part(3 * HOUR, 6 * HOUR, { headline: "Case 1: starts later" })],
    to: "publish",
    expect: "Says when it starts. Never told as in effect now.",
  },
  {
    name: "Two parts with a gap",
    info: [
      part(-MINUTE, 30 * MINUTE, {
        headline: "Case 2: first part, now",
        severity: "Severe",
      }),
      part(2 * HOUR, 5 * HOUR, { headline: "Case 2: second part, later" }),
    ],
    to: "publish",
    expect:
      "Orange now. The time between the parts is told as without a warning.",
  },
  {
    name: "Ends at midnight in Grenada",
    info: [part(-MINUTE, midnight, { headline: "Case 3: ends at midnight" })],
    to: "publish",
    expect: "The end is 00:00 of the right day, in Grenada time.",
  },
  {
    name: "Long text and signs",
    info: [part(-MINUTE, 4 * HOUR, { headline: LONG.slice(0, 160) })],
    to: "publish",
    expect: "The signs show as typed, and nothing scrolls sideways at 390 px.",
  },
  {
    name: "Cancelled",
    info: [part(-MINUTE, 4 * HOUR, { headline: "Case 5: cancelled" })],
    to: "cancel",
    expect: "Ended on the desk, gone from the public list of active warnings.",
  },
  {
    name: "Update that starts later, waiting for approval",
    info: [part(-MINUTE, 4 * HOUR, { headline: "Case 6: before the update" })],
    to: "update",
    expect:
      "Before you publish it, the desk says there will be a time without a warning. Until then the old warning stays in force.",
  },
  {
    name: "Waiting for approval",
    info: [part(-MINUTE, 4 * HOUR, { headline: "Case 7: two people" })],
    to: "submit",
    expect:
      "Open it in two tabs and publish in one: the other is refused, with a reason.",
  },
  {
    name: "In force now, expected later",
    info: [
      part(-MINUTE, 6 * HOUR, {
        headline: "Case 8: expected later",
        onset: at(3 * HOUR),
      }),
    ],
    to: "publish",
    expect: "Both public sites name the time it is expected from.",
  },
  {
    name: "Draft past its end",
    info: [
      part(-3 * HOUR, -HOUR, {
        headline: "Case 9: over",
      }),
    ],
    to: "draft",
    expect:
      "Marked as over on the board, and the check says that its end has passed.",
  },
  {
    name: "All Clear that starts later",
    info: [
      part(2 * HOUR, 5 * HOUR, {
        headline: "Case 10: All Clear, later",
        response_types: ["AllClear"],
      }),
    ],
    to: "publish",
    expect:
      "The board says when it starts. No page says all clear before that.",
  },
];

const say = (line) => process.stdout.write(`${line}\n`);
let token = "";

async function call(method, path, data) {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token && { authorization: `Bearer ${token}` }),
    },
    ...(data && { body: JSON.stringify(data) }),
  });
  const body = await response.text();
  if (!response.ok) {
    throw new Error(
      `${method} ${path}: ${response.status} ${body.slice(0, 400)}`
    );
  }
  return JSON.parse(body);
}

async function publish(id) {
  for (const step of ["submit", "approve", "publish"]) {
    await call("POST", `/cap/alerts/${id}/${step}`, {});
  }
}

async function make({ info, to }) {
  const { id } = await call("POST", "/cap/alerts", {
    sender: "cap@example.com",
    sent: at(-MINUTE),
    status: "Actual",
    msg_type: "Alert",
    scope: "Public",
    info,
  });
  if (to === "submit") await call("POST", `/cap/alerts/${id}/submit`, {});
  if (["publish", "cancel", "update"].includes(to)) await publish(id);
  if (to === "cancel") {
    await call("POST", `/cap/alerts/${id}/cancel`, { note: "Made-up check" });
  }
  if (to !== "update") return id;
  const update = await call("POST", `/cap/alerts/${id}/updates`);
  await call("PATCH", `/cap/alerts/${update.id}`, {
    info: [part(2 * HOUR, 6 * HOUR, { headline: "Case 6: the update, later" })],
  });
  await call("POST", `/cap/alerts/${update.id}/submit`, {});
  return update.id;
}

await requireJourneyStack(API);
const session = await call("POST", "/auth/sessions", {
  ...ACCOUNT,
  client_type: "web",
});
const access = await call("POST", "/auth/sessions/access-token", {
  session_token: session.session_token,
});
token = access.access_token;

let failed = 0;
for (const [index, item] of CASES.entries()) {
  try {
    const id = await make(item);
    say(`${index + 1}. ${item.name}\n   ${DESK}/${id}`);
    say(`   Must be true: ${item.expect}`);
  } catch (error) {
    failed += 1;
    say(`${index + 1}. ${item.name}: NOT MADE. ${error.message}`);
  }
}
process.exitCode = failed ? 1 : 0;
