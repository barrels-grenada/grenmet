// Building a scan list in the background (#3061) for events too large to download
// in one request. The screen starts the export, polls it until it is ready, and
// returns the short-lived link. Pure apart from the calls it is given, so every
// state can be tested with a fake server and no real waiting.

import type {
  TicketingEventAnalytics,
  TicketingScanExportPublic,
} from "@barrelsgd/api-client";
import type { Outcome, Problem } from "@/organiser/errors";
import { readScanExport, requestScanExport } from "@/organiser/scan-export-api";
import type { OrganiserSession } from "@/organiser/session";

/**
 * Events with at least this many tickets build their list in the background from
 * the start. Smaller events download in one request, and switch only if that
 * request stalls (see report-panel.tsx).
 */
export const LARGE_EVENT_TICKETS = 5000;

/**
 * How often a waiting export is read. The server allows six export calls a minute
 * for each organiser, the start included, so this stays at four.
 */
export const EXPORT_POLL_MS = 15_000;

/** Stop waiting after this long, and say so. The export stays on the server. */
export const EXPORT_WAIT_MS = 30 * 60 * 1000;

export interface ExportProgress {
  readonly elapsedSeconds: number;
  readonly status: "queued" | "building";
}

export interface ExportRun {
  /** False once the screen has gone; the wait then ends without a message. */
  readonly active: () => boolean;
  /** Milliseconds since the epoch. Tests replace it. */
  readonly now?: () => number;
  readonly onProgress: (progress: ExportProgress) => void;
  /** Waits for a number of milliseconds. Tests replace it. */
  readonly pause?: (ms: number) => Promise<void>;
  /** Gap between reads. Tests pass a short one. */
  readonly pollMs?: number;
}

/** Whether an event is large enough to build its list in the background from the start. */
export function usesBackgroundExport(
  analytics: Pick<TicketingEventAnalytics, "issued">
): boolean {
  return analytics.issued >= LARGE_EVENT_TICKETS;
}

/** "45 seconds", "1 minute", "3 minutes": the time so far, for a person to read. */
export function elapsedWords(seconds: number): string {
  if (seconds < 60) {
    return `${seconds} ${seconds === 1 ? "second" : "seconds"}`;
  }
  const minutes = Math.floor(seconds / 60);
  return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
}

/** The line shown while the server works on the list. */
export function exportProgressText(progress: ExportProgress): string {
  const soFar = `${elapsedWords(progress.elapsedSeconds)} so far.`;
  if (progress.status === "queued") {
    return `Waiting for the server to start the scan list. ${soFar} Keep this page open.`;
  }
  return `The server is building the scan list. ${soFar} Keep this page open.`;
}

/** Maps the two problems a start can meet that the export has its own words for. */
function exportProblem(problem: Problem): Problem {
  if (problem.kind === "too-large") {
    return { kind: "export-too-large" };
  }
  if (problem.kind === "unavailable") {
    return { kind: "export-unavailable" };
  }
  return problem;
}

/**
 * Only an https link is opened. A link from the server in any other scheme is treated as
 * a failed export, never followed.
 */
function isHttpsLink(url: string | null | undefined): url is string {
  if (!url) {
    return false;
  }
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}

/** The answer for a status that ends the wait, or null while the export is still in progress. */
function finalOutcome(view: TicketingScanExportPublic): Outcome<string> | null {
  switch (view.status) {
    case "ready":
      return isHttpsLink(view.download_url)
        ? { ok: true, value: view.download_url }
        : {
            ok: false,
            problem: { kind: "export-failed", reason: "unexpected" },
          };
    case "failed":
      return {
        ok: false,
        problem: {
          kind: "export-failed",
          reason: view.failure ?? "unexpected",
        },
      };
    case "expired":
      return { ok: false, problem: { kind: "export-expired" } };
    default:
      return null;
  }
}

const defaultPause = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * Starts the export and waits until it is ready. Resolves with the download link
 * (valid for a few minutes, so the caller opens it at once). Any other end is one
 * problem: failed (with the server's code), expired, timed out, or a failed read.
 * A rate limit while waiting pauses for the server's Retry-After and goes on.
 */
export async function buildScanExport(
  session: OrganiserSession,
  organisationId: string,
  eventId: string,
  run: ExportRun
): Promise<Outcome<string>> {
  const now = run.now ?? Date.now;
  const pause = run.pause ?? defaultPause;
  const pollMs = run.pollMs ?? EXPORT_POLL_MS;
  const started = await requestScanExport(session, organisationId, eventId);
  if (!started.ok) {
    return { ok: false, problem: exportProblem(started.problem) };
  }
  const startedAt = now();
  let view = started.value;
  while (true) {
    const final = finalOutcome(view);
    if (final) {
      return final;
    }
    const elapsedMs = now() - startedAt;
    if (elapsedMs >= EXPORT_WAIT_MS) {
      return { ok: false, problem: { kind: "export-timed-out" } };
    }
    run.onProgress({
      elapsedSeconds: Math.floor(elapsedMs / 1000),
      status: view.status === "queued" ? "queued" : "building",
    });
    const step = await pollOnce(session, organisationId, eventId, view, {
      pause,
      pollMs,
      run,
    });
    if ("stop" in step) {
      return step.stop;
    }
    view = step.view;
  }
}

type PollStep = { stop: Outcome<string> } | { view: TicketingScanExportPublic };

/**
 * One wait and one read. A rate limit pauses for the server's Retry-After and
 * keeps the view it had; any other failed read, or a stopped run, ends the wait.
 */
async function pollOnce(
  session: OrganiserSession,
  organisationId: string,
  eventId: string,
  view: TicketingScanExportPublic,
  timing: {
    pause: (ms: number) => Promise<void>;
    pollMs: number;
    run: ExportRun;
  }
): Promise<PollStep> {
  const stopped: PollStep = {
    stop: { ok: false, problem: { kind: "download-stopped" } },
  };
  await timing.pause(timing.pollMs);
  if (!timing.run.active()) {
    return stopped;
  }
  const next = await readScanExport(session, organisationId, eventId, view.id);
  if (next.ok) {
    return { view: next.value };
  }
  if (next.problem.kind !== "rate-limited") {
    return { stop: { ok: false, problem: next.problem } };
  }
  await timing.pause(next.problem.retryAfterSeconds * 1000);
  return timing.run.active() ? { view } : stopped;
}
