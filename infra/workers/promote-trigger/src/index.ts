// Dispatches promote-staging.yml on a Cloudflare cron (#3421). No fetch handler:
// a Worker without one cannot be triggered from the web.

export interface Env {
  GITHUB_DISPATCH_TOKEN?: string;
}

const DISPATCH_URL =
  "https://api.github.com/repos/barrels-grenada/grenmet/actions/workflows/promote-staging.yml/dispatches";

export async function dispatchPromotion(env: Env): Promise<void> {
  const token = env.GITHUB_DISPATCH_TOKEN;
  if (!token) {
    throw new Error("GITHUB_DISPATCH_TOKEN is missing");
  }
  const response = await fetch(DISPATCH_URL, {
    method: "POST",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": "barrels-promote-trigger",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    body: JSON.stringify({ ref: "main" }),
    redirect: "manual",
  });
  // Only 204 is success; any 3xx (redirects are not followed) or other status fails.
  if (response.status !== 204) {
    throw new Error(
      `promote-staging dispatch failed with status ${response.status}`
    );
  }
}

export default {
  async scheduled(_controller: unknown, env: Env): Promise<void> {
    await dispatchPromotion(env);
  },
};
