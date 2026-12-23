#!/usr/bin/env node
// Check the latest eligible slot. A start says nothing about deployment.
import { fileURLToPath } from "node:url";
import { gate } from "./promote-staging.mjs";

const LABEL = "staging-promotion-missed";
const TITLE = "Staging promotion missed at ";
const HOUR_MS = 3_600_000;
const NEXT = /rel="next"/u;
const ISO_TIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/u;

export function promotionSlot(now) {
  const time = Date.parse(now);
  if (!(ISO_TIME.test(now) && Number.isFinite(time))) {
    throw new Error("Expected an ISO time with a time zone");
  }
  // Date.parse can roll an invalid day into the following month.
  const calendar = now.slice(0, 10);
  if (!new Date(calendar).toISOString().startsWith(calendar)) {
    throw new Error("Invalid calendar date");
  }
  if (time > Date.now()) {
    throw new Error("Check time cannot be in the future");
  }

  // A delayed check can cross into the next hour or day.
  const first = new Date(time).setUTCMinutes(17, 0, 0);
  for (let slot = first; time - slot <= 24 * HOUR_MS; slot -= HOUR_MS) {
    const date = new Date(slot);
    const hour = date.getUTCHours();
    const day = date.getUTCDay();
    if (day === 0 || day === 6 || hour < 12 || hour > 21) {
      continue;
    }
    if (time - slot > 25 * 60_000) {
      return date.toISOString();
    }
  }
  return null;
}

function isAlert(issue) {
  return (
    !issue.pull_request &&
    issue.state === "open" &&
    issue.user?.login === "github-actions[bot]" &&
    issue.title.startsWith(TITLE) &&
    issue.labels.some((label) => label.name === LABEL)
  );
}

export function promotionAlert(slot, runs, issues) {
  const alerts = issues.filter(isAlert);
  const scheduled = Date.parse(slot);
  const start = runs.find(
    (run) =>
      run.head_branch === "main" &&
      Date.parse(run.created_at) >= scheduled &&
      run.display_title !== "Promote Staging (dry run)"
  );
  if (!start) {
    return alerts.length ? null : { open: slot };
  }
  // A manual check of a past slot cannot resolve a newer miss.
  const close = alerts
    .filter((issue) => {
      const timestamp = issue.title.slice(
        TITLE.length,
        TITLE.length + slot.length
      );
      return Date.parse(timestamp) <= scheduled;
    })
    .map((issue) => issue.number);
  return close.length ? { close, runId: start.id } : null;
}

function github({ GH_REPO, GH_TOKEN }, fetchImpl) {
  if (!(GH_REPO && GH_TOKEN)) {
    throw new Error("GH_REPO and GH_TOKEN are required");
  }
  async function request(path, method, body) {
    const url = `https://api.github.com/repos/${GH_REPO}${path}`;
    const response = await fetchImpl(url, {
      method: method ?? "GET",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${GH_TOKEN}`,
        "Content-Type": "application/json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      body: JSON.stringify(body),
      redirect: "manual",
    });
    if (path === `/labels/${LABEL}` && response.status === 404) {
      return null;
    }
    if (response.status !== (method === "POST" ? 201 : 200)) {
      throw new Error(`GitHub status ${response.status}`);
    }
    return response;
  }

  // Keep the token on the repository endpoint, even when following pages.
  async function list(path, key) {
    const rows = [];
    for (let page = 1; ; page++) {
      const response = await request(`${path}&page=${page}&per_page=100`);
      const data = await response.json();
      rows.push(...(key ? data[key] : data));
      if (!NEXT.test(response.headers.get("link"))) {
        return rows;
      }
    }
  }
  return { request, list };
}

function alertBody(slot, repo) {
  const local = new Date(slot).toLocaleString("en-US", {
    timeZone: "America/Grenada",
    dateStyle: "full",
    timeStyle: "short",
  });
  const guide = `https://github.com/${repo}/blob/main/docs/operations/staging-promotion-automation.md`;
  return [
    `No promote-staging.yml run on main was found for ${local} in Grenada (UTC-4). Staging may be stale.`,
    `Check the Worker triggers and Actions runs. See the [runbook](${guide}).`,
  ].join("\n\n");
}

export async function checkPromotion(env, fetchImpl = fetch) {
  const { run, reason } = gate(env);
  if (!run) {
    console.log(reason);
    return;
  }
  const slot = promotionSlot(env.NOW || new Date().toISOString());
  if (!slot) {
    console.log("No promotion slot is due for a check.");
    return;
  }

  const { request, list } = github(env, fetchImpl);
  const since = encodeURIComponent(`>=${slot.slice(0, 19)}Z`);
  const runs = await list(
    `/actions/workflows/promote-staging.yml/runs?branch=main&created=${since}`,
    "workflow_runs"
  );
  const issues = await list(`/issues?state=open&labels=${LABEL}`);
  const action = promotionAlert(slot, runs, issues);
  if (!action) {
    return;
  }
  if (action.open) {
    if (!(await request(`/labels/${LABEL}`))) {
      await request("/labels", "POST", { name: LABEL, color: "d93f0b" });
    }
    await request("/issues", "POST", {
      title: TITLE + slot,
      labels: [LABEL],
      body: alertBody(slot, env.GH_REPO),
    });
    return;
  }
  for (const number of action.close) {
    await request(`/issues/${number}/comments`, "POST", {
      body: `Promotion started in [run ${action.runId}](https://github.com/${env.GH_REPO}/actions/runs/${action.runId}).`,
    });
    await request(`/issues/${number}`, "PATCH", { state: "closed" });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await checkPromotion(process.env);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
