import "server-only";

import {
  opsLogCategoryFollowSchema,
  opsLogCategoryListSchema,
  opsLogSummarySubscriptionSchema,
  opslogGetSummarySubscription,
  opslogListCategories,
  opslogSetCategoryFollow,
  opslogSetSummarySubscription,
} from "@barrelsgd/api-client";
import { z } from "zod";
import { listLogs, orgRequest, safeId } from "@/lib/api";
import { load, write } from "@/lib/org-calls";

const choice = z.enum(["true", "false"]).transform((value) => value === "true");
export const categoryFollowFormSchema = z.object({ following: choice });
export const summaryFormSchema = z.object({ subscribed: choice });

export const FOLLOWING_CONFLICT =
  "This choice could not be saved. Check how it stands and try again.";

export function loadFollowing(token: string, slug: string, selected?: string) {
  return load(token, slug, async (orgId) => {
    const logs = (await listLogs(token, orgId)).filter(
      (log) => !log.archived_at
    );
    const log = logs.find(({ id }) => id === selected) ?? logs[0];
    if (!log) return null;
    const path = { log_id: safeId(log.id) };
    const [categories, summary] = await Promise.all([
      orgRequest(token, orgId, opsLogCategoryListSchema, (client) =>
        opslogListCategories({ client, path }).unwrap()
      ),
      orgRequest(token, orgId, opsLogSummarySubscriptionSchema, (client) =>
        opslogGetSummarySubscription({ client, path }).unwrap()
      ),
    ]);
    return { categories, log, logs, summary };
  });
}

export function setCategoryFollow(
  token: string,
  slug: string,
  categoryId: string,
  body: z.output<typeof categoryFollowFormSchema>
) {
  return write(token, slug, FOLLOWING_CONFLICT, async (orgId) => {
    const path = { category_id: safeId(categoryId) };
    const { following } = await orgRequest(
      token,
      orgId,
      opsLogCategoryFollowSchema,
      (client) => opslogSetCategoryFollow({ client, path, body }).unwrap()
    );
    return {
      kind: "ok",
      message: following ? "Category followed." : "Category unfollowed.",
    };
  });
}

export function setSummarySubscription(
  token: string,
  slug: string,
  logId: string,
  body: z.output<typeof summaryFormSchema>
) {
  return write(token, slug, FOLLOWING_CONFLICT, async (orgId) => {
    const path = { log_id: safeId(logId) };
    const { subscribed } = await orgRequest(
      token,
      orgId,
      opsLogSummarySubscriptionSchema,
      (client) => opslogSetSummarySubscription({ client, path, body }).unwrap()
    );
    return {
      kind: "ok",
      message: subscribed
        ? "Daily summary turned on."
        : "Daily summary turned off.",
    };
  });
}
