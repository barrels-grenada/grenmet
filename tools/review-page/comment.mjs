// The one sticky PR comment: link plus a few screens described in text.
import { spawnSync } from "node:child_process";
import { diffText } from "./baseline.mjs";
import { collectTraces, summariseRun, traceViewerUrl } from "./filmstrip.mjs";

export const MARKER = "<!-- review-page -->";
const MAX_SHOTS = 6;

const pathOnly = (url) => {
  if (!url) return;
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return url;
  }
};
const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;

/** Picks 3-6 screens: the first of each flow, then ones with problems. */
export function pickHighlights(manifest, max = MAX_SHOTS) {
  const picked = [];
  const used = new Set();
  const add = (flow, run, step, index) => {
    const key = `${flow.app}/${flow.id}/${run.viewport.name}/${index}`;
    if (used.has(key) || picked.length >= max) return;
    used.add(key);
    picked.push({ flow, run, step, index });
  };
  for (const flow of manifest.flows) {
    const run = flow.runs[0];
    if (run?.steps.length) add(flow, run, run.steps[0], 0);
  }
  for (const flow of manifest.flows) {
    for (const run of flow.runs) {
      run.steps.forEach((step, index) => {
        if (
          step.error ||
          step.consoleErrors?.length ||
          step.networkErrors?.length
        )
          add(flow, run, step, index);
      });
    }
  }
  for (const flow of manifest.flows) {
    const run = flow.runs[0];
    const last = (run?.steps.length ?? 0) - 1;
    if (last > 0) add(flow, run, run.steps[last], last);
  }
  return picked;
}

function describe({ flow, run, step, index }) {
  const hops = step.hops?.length ?? 0;
  const problems =
    (step.error ? 1 : 0) +
    (step.consoleErrors?.length ?? 0) +
    (step.networkErrors?.length ?? 0);
  const final = pathOnly(step.hops?.at(-1)?.url);
  return `- ${flow.app} / ${flow.name}, ${run.viewport.name} step ${index + 1} "${step.label}": ${seconds(step.durationMs ?? 0)}, ${hops} hop${hops === 1 ? "" : "s"}${final ? `, ends at ${final}` : ""}${problems ? `, ${problems} problem${problems === 1 ? "" : "s"}` : ""}`;
}

/** One line per step that differs from its baseline, biggest first. */
export function changedSteps(manifest) {
  const rows = [];
  for (const flow of manifest.flows)
    for (const run of flow.runs)
      run.steps.forEach((step, index) => {
        if (step.diff?.status === "changed")
          rows.push({ flow, index, run, step });
      });
  return rows.sort((a, b) => b.step.diff.percent - a.step.diff.percent);
}

const changedLines = (manifest) => {
  const rows = changedSteps(manifest);
  if (rows.length === 0) return [];
  return [
    `Changed from the dev baseline (${rows.length}):`,
    ...rows.map(
      ({ flow, run, step, index }) =>
        `- ${flow.app} / ${flow.name}, ${run.viewport.name} step ${index + 1} "${step.label}": ${diffText(step.diff)}`
    ),
    "",
  ];
};

/** Trace links, or the reason there are none (staging runs trace nothing). */
export function traceLines(manifest, url) {
  const traces = collectTraces(manifest);
  if (traces.length === 0)
    return [
      "Traces are off for this run (staging sits behind basic auth, and a trace would keep the credentials).",
    ];
  const base = url.endsWith("/") ? url : `${url}/`;
  const encode = (path) => encodeURI(path).replace(/#/gu, "%23");
  return [
    "Playwright traces (open in the viewer, or download the zip and run `npx playwright show-trace <zip>`):",
    ...traces.map((t) => {
      const zip = `${base}${encode(t.trace)}`;
      return `- ${t.app} / ${t.flow}, ${t.viewport}: [viewer](${traceViewerUrl(zip)}) · [zip](${zip})`;
    }),
  ];
}

export function buildComment({ manifest, url, sha }) {
  const rows = manifest.flows.map((flow) => {
    const totals = flow.runs.map(summariseRun);
    const steps = Math.max(...totals.map((t) => t.steps));
    const slowest = totals
      .map((t) => t.slowest)
      .filter(Boolean)
      .sort((a, b) => b.durationMs - a.durationMs)[0];
    const errors = totals.reduce((sum, t) => sum + t.errors, 0);
    return `| ${flow.app} | ${flow.name} | ${steps} | ${slowest ? `${seconds(slowest.durationMs)} (${slowest.label})` : "-"} | ${errors} |`;
  });
  const shots = pickHighlights(manifest).map(describe);
  return [
    MARKER,
    `**Review page:** ${url}`,
    "",
    `Filmstrip of key flows at \`${String(sha).slice(0, 9)}\`, phone and desktop, with redirect hops, timings, console and network errors and a Playwright trace per flow. Served from Marcus100, so it opens on the home network or Tailscale.`,
    "",
    "| App | Flow | Steps | Slowest step | Errors |",
    "| --- | --- | --- | --- | --- |",
    ...rows,
    "",
    ...changedLines(manifest),
    "Screens to look at first:",
    ...shots,
    "",
    ...traceLines(manifest, url),
    "",
  ].join("\n");
}

/** The sticky comment: starts with the marker and was written by `login`. */
export const findStickyComment = (comments, login) =>
  comments.find((c) => c.body?.startsWith(MARKER) && c.user?.login === login);

const gh = (args, input) => {
  const result = spawnSync("gh", args, { encoding: "utf8", input });
  if (result.status !== 0)
    throw new Error(
      `gh ${args.slice(0, 3).join(" ")} failed: ${result.stderr}`
    );
  return result.stdout;
};

/** Posts the comment, or updates the existing one with the marker. */
export function upsertComment({ repo, pr, body }) {
  const login = gh(["api", "user", "--jq", ".login"]).trim();
  const listed = JSON.parse(
    gh([
      "api",
      "--paginate",
      "--slurp",
      `repos/${repo}/issues/${pr}/comments?per_page=100`,
    ]) || "[]"
  ).flat();
  const existing = findStickyComment(listed, login);
  const payload = JSON.stringify({ body });
  if (existing) {
    gh(
      [
        "api",
        "-X",
        "PATCH",
        `repos/${repo}/issues/comments/${existing.id}`,
        "--input",
        "-",
      ],
      payload
    );
    return { action: "updated", id: existing.id };
  }
  const created = JSON.parse(
    gh(
      [
        "api",
        "-X",
        "POST",
        `repos/${repo}/issues/${pr}/comments`,
        "--input",
        "-",
      ],
      payload
    )
  );
  return { action: "created", id: created.id };
}
