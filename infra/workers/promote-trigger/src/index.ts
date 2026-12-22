// No fetch handler: only Cloudflare cron can trigger this Worker.
export interface Env {
  GITHUB_DISPATCH_TOKEN?: string;
}

const REPO = "/repos/barrels-grenada/grenmet";
const WORKFLOW = `${REPO}/actions/workflows/promote-staging.yml`;
const LABEL = "staging-promotion-missed";
const TITLE = "Staging promotion missed at ";
const PLAN = /^(\d+),(\d+) (\d+)-(\d+) \* \* MON-FRI$/u;

interface Alert {
  number: number;
  slot: string;
  state: string;
}

interface Observation {
  cron: string;
  enabled?: string;
  hold?: string;
  issue?: Alert;
  lastStart: string | null;
  now: number;
}

// The first minute of the Worker cron dispatches, the second checks that hour.
// Never carry a missed slot into the next working day.
export function promotionAlert(observation: Observation) {
  const { cron, now, enabled, hold, lastStart, issue } = observation;
  if (enabled !== "true" || hold === "true") {
    return null;
  }
  const plan = PLAN.exec(cron);
  if (!plan) {
    throw new Error("Unexpected promotion cron");
  }
  const date = new Date(now);
  const hour = date.getUTCHours();
  const start = lastStart ? Date.parse(lastStart) : Number.NEGATIVE_INFINITY;
  const slot = date.setUTCMinutes(Number(plan[1]), 0, 0);
  if (
    date.getUTCDay() === 0 ||
    date.getUTCDay() === 6 ||
    hour < Number(plan[3]) ||
    hour > Number(plan[4]) ||
    now - slot <= 30 * 60_000 ||
    start >= slot
  ) {
    if (issue?.state === "open" && start >= Date.parse(issue.slot)) {
      return { close: issue.number };
    }
    return null;
  }
  if (issue && (issue.state === "open" || Date.parse(issue.slot) >= slot)) {
    return null;
  }
  return { open: date.toISOString() };
}

async function github(env: Env, path: string, method = "GET", body?: object) {
  const token = env.GITHUB_DISPATCH_TOKEN;
  if (!token) {
    throw new Error("GITHUB_DISPATCH_TOKEN is missing");
  }
  const response = await fetch(`https://api.github.com${path}`, {
    method,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": "barrels-promote-trigger",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    body: JSON.stringify(body),
    redirect: "manual",
  });
  if (!response.ok) {
    throw new Error(
      `promote-staging ${method} failed with status ${response.status}`,
      { cause: response.status }
    );
  }
  return response;
}

export async function dispatchPromotion(env: Env): Promise<void> {
  const response = await github(env, `${WORKFLOW}/dispatches`, "POST", {
    ref: "main",
  });
  if (response.status !== 204) {
    throw new Error(
      `promote-staging dispatch failed with status ${response.status}`
    );
  }
}

async function switches(env: Env) {
  const flags = new Map<string, string>();
  for (let page = 1; ; page++) {
    const response = await github(
      env,
      `${REPO}/actions/variables?per_page=100&page=${page}`
    );
    const { variables, total_count: count } = (await response.json()) as {
      variables: { name: string; value: string }[];
      total_count: number;
    };
    for (const { name, value } of variables) {
      flags.set(name, value);
    }
    if (page * 100 >= count) {
      return {
        enabled: flags.get("PROMOTE_STAGING_ENABLED"),
        hold: flags.get("PROMOTE_STAGING_HOLD"),
      };
    }
  }
}

async function latestAlert(env: Env): Promise<Alert | undefined> {
  // A public issue with a copied title must never control the monitor.
  const user = await github(env, "/user");
  const { login } = (await user.json()) as { login: string };
  const response = await github(
    env,
    `${REPO}/issues?labels=${LABEL}&creator=${encodeURIComponent(login)}&state=all&sort=created&direction=desc&per_page=100`
  );
  const issues = (await response.json()) as {
    number: number;
    title: string;
    state: string;
    pull_request?: unknown;
  }[];
  const issue = issues.find(
    (item) => !item.pull_request && item.title.startsWith(TITLE)
  );
  if (issue) {
    return {
      number: issue.number,
      state: issue.state,
      slot: issue.title.slice(TITLE.length),
    };
  }
}

async function checkPromotion(env: Env, cron: string, now: number) {
  const response = await github(
    env,
    `${WORKFLOW}/runs?branch=main&per_page=10`
  );
  const { workflow_runs: runs } = (await response.json()) as {
    workflow_runs: { run_started_at: string | null }[];
  };
  const action = promotionAlert({
    cron,
    now,
    lastStart: runs.find((run) => run.run_started_at)?.run_started_at ?? null,
    ...(await switches(env)),
    issue: await latestAlert(env),
  });
  if (!action) {
    return;
  }
  if ("open" in action) {
    await github(env, `${REPO}/issues`, "POST", {
      title: TITLE + action.open,
      labels: [LABEL],
      body: "No promote-staging.yml start on main within 30 minutes. Staging may be stale. Check the Worker triggers and Actions runs against docs/operations/staging-promotion-automation.md.",
    });
  } else {
    await github(env, `${REPO}/issues/${action.close}`, "PATCH", {
      state: "closed",
    });
  }
}

// The check needs more token rights than the dispatch. Until the owner grants
// them (runbook) GitHub answers 403 and the check stays quiet.
function skipWithoutRights(error: unknown) {
  if (!(error instanceof Error && error.cause === 403)) {
    throw error;
  }
}

export default {
  async scheduled(
    { cron = "", scheduledTime = 0 }: { cron?: string; scheduledTime?: number },
    env: Env
  ): Promise<void> {
    const plan = PLAN.exec(cron);
    // Only the check minute checks; anything else dispatches, as before.
    if (plan && new Date(scheduledTime).getUTCMinutes() === Number(plan[2])) {
      return checkPromotion(env, cron, scheduledTime).catch(skipWithoutRights);
    }
    await dispatchPromotion(env);
  },
};
