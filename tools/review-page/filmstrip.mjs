// The static filmstrip page: per flow, a strip of screens with step number,
// time, redirect hops and errors. Plain HTML, no scripts, so it opens
// anywhere (the Marcus100 file server, a phone, a downloaded folder).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { diffText } from "./baseline.mjs";

const AMP = /&/gu;
const LT = /</gu;
const GT = />/gu;
const QUOT = /"/gu;
const APOS = /'/gu;

export const escapeHtml = (value) =>
  String(value)
    .replace(AMP, "&amp;")
    .replace(LT, "&lt;")
    .replace(GT, "&gt;")
    .replace(QUOT, "&quot;")
    .replace(APOS, "&#39;");

const seconds = (ms) => `${(ms / 1000).toFixed(2)} s`;
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
// Keep file names safe inside href/src.
const href = (path) => encodeURI(path).replace(/#/gu, "%23");

/** Totals for one flow run (one viewport): hops, time, errors. */
export function summariseRun(run) {
  const steps = run.steps ?? [];
  const hops = steps.reduce((sum, step) => sum + (step.hops?.length ?? 0), 0);
  const errors = steps.reduce(
    (sum, step) =>
      sum +
      (step.consoleErrors?.length ?? 0) +
      (step.networkErrors?.length ?? 0) +
      (step.error ? 1 : 0),
    0
  );
  const totalMs = steps.reduce((sum, step) => sum + (step.durationMs ?? 0), 0);
  const slowest = steps.reduce(
    (best, step) => (step.durationMs > (best?.durationMs ?? -1) ? step : best),
    undefined
  );
  return { errors, hops, slowest, steps: steps.length, totalMs };
}

/** Hosted Playwright trace viewer for a trace zip at a reachable URL. */
export const traceViewerUrl = (traceUrl) =>
  `https://trace.playwright.dev/?trace=${encodeURIComponent(traceUrl)}`;

/** Every run that kept a trace: { app, flow, viewport, trace }. */
export function collectTraces(manifest) {
  return manifest.flows.flatMap((flow) =>
    flow.runs
      .filter((run) => run.trace)
      .map((run) => ({
        app: flow.app,
        flow: flow.name,
        trace: run.trace,
        viewport: run.viewport.name,
      }))
  );
}

function renderStep(step, index) {
  const hops = step.hops ?? [];
  const problems = [
    ...(step.error ? [`step failed: ${step.error}`] : []),
    ...(step.consoleErrors ?? []).map((text) => `console: ${text}`),
    ...(step.networkErrors ?? []).map((text) => `network: ${text}`),
  ];
  const hopLines = hops
    .map((hop) => `${escapeHtml(hop.status)} ${escapeHtml(hop.url)}`)
    .join("<br>");
  const problemLines = problems.map((text) => escapeHtml(text)).join("<br>");
  const diff = diffText(step.diff);
  const diffLine = diff
    ? `<p class="${step.diff.status === "changed" ? "chg" : "m"}">${escapeHtml(diff)}</p>`
    : "";
  return `<div class="f${problems.length > 0 ? " bad" : ""}${step.diff?.status === "changed" ? " changed" : ""}"><a href='${escapeHtml(href(step.screenshot))}'><img src='${escapeHtml(href(step.screenshot))}' loading=lazy alt='${escapeHtml(step.label)}'></a><p><b>${index + 1}. ${escapeHtml(step.label)}</b> · ${seconds(step.durationMs ?? 0)}</p>${diffLine}<p class=m>${hopLines}</p>${problemLines ? `<p class=err>${problemLines}</p>` : ""}</div>`;
}

function renderRun(run) {
  const totals = summariseRun(run);
  const trace = run.trace
    ? ` · <a href='${escapeHtml(href(run.trace))}'>Playwright trace</a>`
    : "";
  return `<h3>${escapeHtml(run.viewport.name)} (${run.viewport.width}x${run.viewport.height})</h3><p class=m>${plural(totals.steps, "screen")} captured, ${plural(totals.hops, "hop")}, ${seconds(totals.totalMs)} in total, ${plural(totals.errors, "error")}${trace}</p><div class=strip>${(run.steps ?? []).map(renderStep).join("\n")}</div>`;
}

const STYLE =
  "body{font:14px system-ui;margin:24px;background:#f6f6f8}h2{margin-top:32px}.strip{display:flex;gap:12px;overflow-x:auto;padding:8px 0}.f{flex:0 0 220px;background:#fff;border:1px solid #ddd;border-radius:8px;padding:6px}.f.bad{border-color:#c0392b}.f.changed{border-color:#d68910;border-width:2px}.chg{color:#b9770e;font-weight:600}.f img{width:100%;border:1px solid #eee}.f p{margin:4px 0;font-size:12px;word-break:break-all}.m{color:#555}.err{color:#c0392b}";

/**
 * manifest: { title, pr?, sha?, baseUrls, generatedAt, flows: [{ app, id,
 * name, runs: [{ viewport, trace, steps: [...] }] }] }
 */
export function renderFilmstrip(manifest) {
  const sections = manifest.flows
    .map(
      (flow) =>
        `<h2>${escapeHtml(flow.app)} · ${escapeHtml(flow.name)}</h2>${flow.runs.map(renderRun).join("\n")}`
    )
    .join("\n");
  const where = Object.entries(manifest.baseUrls ?? {})
    .map(([app, url]) => `${escapeHtml(app)}: ${escapeHtml(url)}`)
    .join(", ");
  return `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>${escapeHtml(manifest.title)}</title><style>${STYLE}</style><h1>${escapeHtml(manifest.title)}</h1><p class=m>${where ? `Captured against ${where}. ` : ""}${manifest.generatedAt ? `Generated ${escapeHtml(manifest.generatedAt)}. ` : ""}Times are seconds from the start of each step. Hops are document responses (redirects included).</p>\n${sections}\n`;
}

/** Writes index.html and manifest.json into `dir`; returns the html path. */
export function writeFilmstrip(dir, manifest) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`
  );
  const file = join(dir, "index.html");
  writeFileSync(file, renderFilmstrip(manifest));
  return file;
}
