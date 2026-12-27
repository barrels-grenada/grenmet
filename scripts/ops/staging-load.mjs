#!/usr/bin/env node
// A small load test of the staging weather site, to learn how many page views a
// second it carries (docs/operations/storm-load-test.md). Reads only, no
// dependencies, staging only: the address is fixed below on purpose.
//
//   node scripts/ops/staging-load.mjs          prints the plan, sends nothing
//   node scripts/ops/staging-load.mjs --run    runs it (CF_ACCESS_CLIENT_ID and
//                                              CF_ACCESS_CLIENT_SECRET must be set)
//
// It stops by itself: see LIMITS. Ctrl+C stops it at once. Exit code 0: every step
// was carried; 1: a limit stopped it (a result too); 2: it could not start.

import { writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { accessHeaders } from "./staging-smoke.mjs";

const SITE = "https://weather.staging.barrels.gd";
const STAFF_PROBE = "https://api.staging.barrels.gd/api/v1/utils/ready/";
// Staging has its own server. This only proves that live does not feel the test.
const LIVE_PROBE = "https://weather.barrels.gd/api/health";

/**
 * What a storm visitor opens; the last one is what an open page asks by itself. A mix
 * of its own: it does not stand for many tabs that stay open.
 */
const VERSION = "/api/alerts/version";
export const PATHS = ["/", "/alerts", "/", "/weather", VERSION];
const PAGES_IN_TURN = PATHS.filter((path) => path !== VERSION).length;
export const STEPS = [2, 5, 10, 20].map((perSecond) => ({
  perSecond,
  seconds: 180,
}));

export const LIMITS = {
  /** In all. Few on purpose: each can send an error report, and staging and live share that allowance. */
  failures: 20,
  /** Requests waiting at the same time: the site no longer keeps up. */
  inFlight: 60,
  /** 95 of 100 answers in one step must be faster. Judged from 40 answers on. */
  p95Ms: 4000,
  /** Two slow or failed probes in a row, staff side or live. */
  probeMs: 3000,
  requestMs: 10_000,
  /** The end, whatever happens. */
  totalSeconds: 780,
};

export function percentile(values, share) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[
    Math.min(sorted.length - 1, Math.ceil(sorted.length * share) - 1)
  ];
}

/** Why the test must stop now, or null. */
export function stopReason(state) {
  if (state.interrupted) return "stopped by hand";
  if (state.elapsedSeconds >= LIMITS.totalSeconds) return "time is up";
  if (state.failures >= LIMITS.failures)
    return `${state.failures} failed requests`;
  if (state.inFlight >= LIMITS.inFlight)
    return `${state.inFlight} requests waiting at once`;
  if (state.slowStaffProbes >= 2) return "the staff side of staging is slow";
  if (state.slowLiveProbes >= 2) return "the live site is slow";
  if (state.times.length >= 40) {
    const p95 = percentile(state.times, 0.95);
    if (p95 > LIMITS.p95Ms) return `95 of 100 answers took up to ${p95} ms`;
  }
  return null;
}

export function plan() {
  const views = STEPS.reduce((sum, s) => sum + s.perSecond * s.seconds, 0);
  return [
    `Site: ${SITE}`,
    `Steps: ${STEPS.map((s) => `${s.perSecond}/s for ${s.seconds} s`).join(", ")} (${views} requests at most)`,
    `Of every ${PATHS.length} requests ${PAGES_IN_TURN} open a page and the other is the check of an open page`,
    `Stops at: ${LIMITS.failures} failures, ${LIMITS.inFlight} waiting, 95 of 100 slower than ${LIMITS.p95Ms} ms, two slow probes (staff side or live), ${LIMITS.totalSeconds} s in all`,
  ].join("\n");
}

/** A page with status 200 that says it can't read the warnings, or lacks a part. */
const FALLBACK = /Alerts unavailable|<template data-dgst="(?!BAILOUT)/u;

async function timed(url, { fetcher, headers = {}, signal }) {
  const started = performance.now();
  try {
    // A redirect is the sign-in gate: following it would send the pass elsewhere.
    const response = await fetcher(url, {
      headers,
      redirect: "manual",
      signal: AbortSignal.any(
        [AbortSignal.timeout(LIMITS.requestMs), signal].filter(Boolean)
      ),
    });
    const fallback = FALLBACK.test(await response.text());
    const page = response.status === 200;
    return {
      ms: Math.round(performance.now() - started),
      ok: page && !fallback,
      status: page && fallback ? "200 without its content" : response.status,
    };
  } catch (error) {
    return {
      ms: Math.round(performance.now() - started),
      ok: false,
      status: error.name,
    };
  }
}

/** Asks each address once: which ones this release has, or why not to start. */
async function opening({ fetcher, headers, log, signal }) {
  let paths = PATHS;
  for (const path of new Set(PATHS)) {
    const first = await timed(`${SITE}${path}`, { fetcher, headers, signal });
    if (signal?.aborted) return { stopped: "stopped by hand" };
    if (path === VERSION && first.status === 404) {
      // A release from before open pages asked for it: test the pages alone.
      paths = PATHS.filter((known) => known !== VERSION);
      log(`${VERSION} is not in this release, so it is left out`);
    } else if (!first.ok)
      return { stopped: `${path} answered ${first.status}` };
  }
  return { paths };
}

export async function run({
  fetcher = fetch,
  headers = {},
  log = console.log,
  signal,
  steps = STEPS,
  probeEverySeconds = 10,
} = {}) {
  const { paths, stopped: closed } = await opening({
    fetcher,
    headers,
    log,
    signal,
  });
  if (closed) return { started: false, stopped: closed, steps: [] };

  // Ends what is still under way: by Ctrl+C or when a limit is reached.
  const end = new AbortController();
  signal?.addEventListener("abort", () => end.abort(), { once: true });
  const begun = performance.now();
  const state = {
    failures: 0,
    inFlight: 0,
    slowLiveProbes: 0,
    slowStaffProbes: 0,
    times: [],
  };
  const reason = () =>
    stopReason({
      ...state,
      elapsedSeconds: (performance.now() - begun) / 1000,
      interrupted: signal?.aborted ?? false,
    });
  const probe = async () => {
    const [staff, live] = await Promise.all([
      timed(STAFF_PROBE, { fetcher, headers, signal: end.signal }),
      // Never the staging pass on a live address.
      timed(LIVE_PROBE, { fetcher, signal: end.signal }),
    ]);
    const slow = ({ ms, ok }) => !ok || ms > LIMITS.probeMs;
    state.slowStaffProbes = slow(staff) ? state.slowStaffProbes + 1 : 0;
    state.slowLiveProbes = slow(live) ? state.slowLiveProbes + 1 : 0;
  };
  const view = async (path) => {
    state.inFlight += 1;
    const { times } = state;
    const answer = await timed(`${SITE}${path}`, {
      fetcher,
      headers,
      signal: end.signal,
    });
    state.inFlight -= 1;
    // Cut off by the end of the test, so it says nothing about the site.
    if (end.signal.aborted) return;
    times.push(answer.ms);
    if (!answer.ok) state.failures += 1;
  };

  const done = [];
  let sent = 0;
  let stopped = null;
  const waiting = new Set();
  const track = (promise) => {
    waiting.add(promise);
    promise.finally(() => waiting.delete(promise));
  };
  for (const { perSecond, seconds } of steps) {
    state.times = [];
    const failuresBefore = state.failures;
    const stepBegun = performance.now();
    let nextProbe = 0;
    for (let index = 0; index < perSecond * seconds; index += 1) {
      stopped = reason();
      if (stopped) break;
      const second = index / perSecond;
      if (second >= nextProbe) {
        track(probe());
        nextProbe += probeEverySeconds;
      }
      const path = PATHS[index % PATHS.length];
      // An address that this release lacks leaves a gap, so the pages get as many
      // requests as in a release that has it, and the two runs can be compared.
      if (paths.includes(path)) {
        track(view(path));
        sent += 1;
      }
      const due = stepBegun + ((index + 1) / perSecond) * 1000;
      await sleep(Math.max(0, due - performance.now()));
    }
    // The last answers of a step count too, before it is called carried.
    if (stopped) end.abort();
    await Promise.all(waiting);
    stopped ??= reason();
    const { times } = state;
    const step = {
      perSecond,
      pagesPerSecond: (perSecond * PAGES_IN_TURN) / PATHS.length,
      answers: times.length,
      failures: state.failures - failuresBefore,
      medianMs: percentile(times, 0.5),
      p95Ms: percentile(times, 0.95),
      carried: stopped === null,
    };
    done.push(step);
    log(JSON.stringify(step));
    if (stopped) break;
  }
  return { started: true, stopped, sent, paths, steps: done };
}

async function main() {
  console.log(plan());
  if (!process.argv.includes("--run")) {
    console.log("Nothing was sent. Add --run to start.");
    return;
  }
  const headers = accessHeaders(
    process.env.CF_ACCESS_CLIENT_ID,
    process.env.CF_ACCESS_CLIENT_SECRET
  );
  if (Object.keys(headers).length === 0) {
    console.error("The staging pass is not set. Nothing was sent.");
    process.exitCode = 2;
    return;
  }
  const stop = new AbortController();
  process.once("SIGINT", () => stop.abort());
  const result = await run({ headers, signal: stop.signal });
  const file = `staging-load-${new Date().toISOString().slice(0, 16).replace(":", "")}.json`;
  writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`);
  console.log(
    result.stopped ? `Stopped: ${result.stopped}.` : "Every step was carried."
  );
  console.log(`Written to ${file}`);
  if (!result.started) process.exitCode = 2;
  else if (result.stopped) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
