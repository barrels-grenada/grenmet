import "server-only";
import type { OpsLogList } from "@barrelsgd/api-client";
import {
  opsLogEditRuleSchema,
  opsLogPublicSchema,
  opslogCreateLog,
} from "@barrelsgd/api-client";
import { z } from "zod";
import type { ActionResult } from "@/lib/actions";
import { OpsApiError, orgRequest } from "@/lib/api";
import { readLogs } from "@/lib/log-airports";
import { LOG_START_WORDS } from "@/lib/log-start-words";
import { write } from "@/lib/org-calls";

export const logStartSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, LOG_START_WORDS.empty)
    .max(80, LOG_START_WORDS.long),
  edit_rule: opsLogEditRuleSchema.extract(["open", "append_only"]),
});

function opened(slug: string, id: string, bySomeoneElse = false): ActionResult {
  return {
    kind: "ok",
    message: bySomeoneElse ? LOG_START_WORDS.opened : "Log started.",
    ...(bySomeoneElse ? { notice: "opened" } : {}),
    to: `/${encodeURIComponent(slug)}/log?${new URLSearchParams({ log: id })}`,
  };
}

async function readForStart(token: string, orgId: string) {
  try {
    return await readLogs(token, orgId, true);
  } catch (error) {
    if (error instanceof OpsApiError && [401, 403].includes(error.status)) {
      throw error;
    }
    return null;
  }
}

function currentLog(
  list: OpsLogList | null,
  slug: string,
  input: z.output<typeof logStartSchema>,
  openExisting: boolean
): ActionResult | undefined {
  if (!list) return { kind: "conflict", message: LOG_START_WORDS.unreadable };
  if (!list.can_manage) {
    return {
      kind: "forbidden",
      message:
        "Your role does not allow this. Ask an administrator for access.",
    };
  }
  const matching = list.data.find(
    (log) =>
      !log.archived_at &&
      log.name === input.name &&
      log.edit_rule === input.edit_rule
  );
  if (matching) return opened(slug, matching.id);
  if (
    list.data.some(
      (log) =>
        log.archived_at && log.name.toLowerCase() === input.name.toLowerCase()
    )
  ) {
    return { kind: "conflict", message: LOG_START_WORDS.archived };
  }
  const open = list.data.find((log) => !log.archived_at);
  return open && openExisting ? opened(slug, open.id, true) : undefined;
}

export function startLog(
  token: string,
  slug: string,
  input: z.output<typeof logStartSchema>
) {
  return write(token, slug, LOG_START_WORDS.conflict, async (orgId) => {
    const before = await readForStart(token, orgId);
    const outcome = currentLog(before, slug, input, false);
    if (outcome) return outcome;

    if (!before?.data.some((log) => !log.archived_at)) {
      try {
        const log = await orgRequest(
          token,
          orgId,
          opsLogPublicSchema,
          (client) =>
            opslogCreateLog({
              client,
              body: { ...input, only_if_no_open_log: true },
            }).unwrap()
        );
        return opened(slug, log.id);
      } catch (error) {
        if (!(error instanceof OpsApiError && error.status === 409))
          throw error;
      }
    }

    const after = await readForStart(token, orgId);
    return (
      currentLog(after, slug, input, true) ?? {
        kind: "conflict",
        message: LOG_START_WORDS.conflict,
      }
    );
  });
}
