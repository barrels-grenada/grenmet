import "server-only";

import {
  opsLogEditRuleSchema,
  opsLogPublicSchema,
  opslogCreateLog,
} from "@barrelsgd/api-client";
import { z } from "zod";
import { orgRequest } from "@/lib/api";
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

function started(slug: string, id: string) {
  return {
    kind: "ok",
    message: "Log started.",
    to: `/${encodeURIComponent(slug)}/log?${new URLSearchParams({ log: id })}`,
  } as const;
}

export function startLog(
  token: string,
  slug: string,
  input: z.output<typeof logStartSchema>
) {
  return write(token, slug, LOG_START_WORDS.conflict, async (orgId) => {
    const { can_manage, data } = await readLogs(token, orgId, true);
    if (!can_manage) {
      return {
        kind: "forbidden",
        message:
          "Your role does not allow this. Ask an administrator for access.",
      };
    }

    // FastAPI's unique organisation/name constraint also covers simultaneous
    // copies of the POST. If a reply was lost, reopening the same log is safe.
    const matching = data.find(
      (log) =>
        !log.archived_at &&
        log.name === input.name &&
        log.edit_rule === input.edit_rule
    );
    if (matching) return started(slug, matching.id);
    if (
      data.some(
        (log) =>
          log.archived_at && log.name.toLowerCase() === input.name.toLowerCase()
      )
    ) {
      return { kind: "conflict", message: LOG_START_WORDS.archived };
    }
    if (data.some((log) => !log.archived_at)) {
      return { kind: "conflict", message: LOG_START_WORDS.open };
    }
    const log = await orgRequest(token, orgId, opsLogPublicSchema, (client) =>
      opslogCreateLog({ client, body: input }).unwrap()
    );
    return started(slug, log.id);
  });
}
