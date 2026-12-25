// Only Cloudflare cron can trigger this Worker. There is no fetch handler.
export interface Env {
  GITHUB_DISPATCH_TOKEN?: string;
}

const WORKFLOWS = new Map([
  [17, "promote-staging.yml"],
  [48, "staging-promotion-check.yml"],
]);

async function scheduled(
  { scheduledTime }: { scheduledTime: number },
  env: Env
): Promise<void> {
  const workflow = WORKFLOWS.get(new Date(scheduledTime).getUTCMinutes());
  if (!workflow) {
    throw new Error("Unexpected promotion minute");
  }
  const token = env.GITHUB_DISPATCH_TOKEN;
  if (!token) {
    throw new Error("GITHUB_DISPATCH_TOKEN is missing");
  }
  const url = `https://api.github.com/repos/barrels-grenada/grenmet/actions/workflows/${workflow}/dispatches`;
  const response = await fetch(url, {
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
    throw new Error(String(response.status));
  }
}

export default { scheduled };
