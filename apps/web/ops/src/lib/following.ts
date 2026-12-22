import "server-only";

import type { ActionResult } from "@/lib/actions";
import {
  failure,
  loadFailure,
  openLogFor,
  organisationId,
} from "@/lib/actions";
import {
  getSummarySubscription,
  listLogCategories,
  OpsApiError,
  setCategoryFollow,
  setSummarySubscription,
} from "@/lib/api";
import { FORM_SUCCESS } from "@/lib/notice";

export async function loadFollowing(
  token: string,
  slug: string,
  logId?: string
) {
  try {
    const selection = await openLogFor(token, slug, logId);
    if (!selection) return { kind: "not-found" } as const;
    const { organisation, logs, log } = selection;
    if (!log) return { kind: "no-log" } as const;
    const [summary, categories] = await Promise.all([
      getSummarySubscription(token, organisation.id, log.id),
      listLogCategories(token, organisation.id, log.id),
    ]);
    return { kind: "ok", logs, log, summary, categories } as const;
  } catch (error) {
    return loadFailure(error);
  }
}

export async function saveFollowing(
  token: string,
  slug: string,
  choice:
    | { logId: string; subscribed: boolean }
    | { categoryId: string; following: boolean }
): Promise<ActionResult> {
  try {
    const orgId = await organisationId(token, slug);
    if (!orgId) return { kind: "not-found" };
    if ("logId" in choice) {
      const { subscribed } = await setSummarySubscription(
        token,
        orgId,
        choice.logId,
        choice.subscribed
      );
      const form = subscribed ? "subscribe" : "unsubscribe";
      return { kind: "ok", form, message: FORM_SUCCESS[form] };
    }
    const { following } = await setCategoryFollow(
      token,
      orgId,
      choice.categoryId,
      choice.following
    );
    const form = following ? "follow" : "unfollow";
    return { kind: "ok", form, message: FORM_SUCCESS[form] };
  } catch (error) {
    if (error instanceof OpsApiError && error.status === 404) {
      return { kind: "not-found", message: "Not found." };
    }
    return failure(error);
  }
}
