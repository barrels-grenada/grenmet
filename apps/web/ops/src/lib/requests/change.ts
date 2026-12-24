import "server-only";

import type { SenderRequestDetail } from "@barrelsgd/api-client";
import {
  requestsApproveRequest,
  requestsAssignRequest,
  requestsCompleteRequest,
  requestsCreateRequestNote,
  requestsDeclineRequest,
  requestsRejectRequest,
  requestsReopenRequest,
  requestsStartRequest,
  requestsWaitForRequestSender,
  senderRequestDetailSchema,
} from "@barrelsgd/api-client";
import type { ActionResult } from "@/lib/actions";
import { OpsApiError, orgRequest, safeId } from "@/lib/api";
import { write } from "@/lib/reports";
import type { ChangeRequest } from "@/lib/requests/inputs";
import { itemsPrint } from "@/lib/requests/inputs";
import { readRequest } from "@/lib/requests/load";

/** Said for a 409; the API's own sentence goes first where it says more. */
export const REQUEST_CONFLICT =
  "Somebody else worked on this request after you opened it, so nothing was changed. Look at it again first.";
export const TAKEN_NOT_STARTED =
  "The request is yours, but it is not marked as started. Read the page again.";
/** FastAPI names states in codes there (`transitions.py`). */
const IN_CODES = "A request that is ";

type Client = Parameters<Parameters<typeof orgRequest>[3]>[0];

function operation(id: string, input: ChangeRequest, team: string | null) {
  const path = { request_id: safeId(id) };
  return (client: Client): Promise<unknown> => {
    const call = { client, path };
    switch (input.change) {
      case "start":
        return requestsStartRequest(call).unwrap();
      case "take": {
        const body = { assignee_user_id: input.writer, team };
        return requestsAssignRequest({ ...call, body }).unwrap();
      }
      case "assign": {
        const { assignee_user_id, team: chosen } = input;
        const body = { assignee_user_id, team: chosen };
        return requestsAssignRequest({ ...call, body }).unwrap();
      }
      case "note": {
        const body = { text: input.text };
        return requestsCreateRequestNote({ ...call, body }).unwrap();
      }
      case "reopen": {
        const body = { reason: input.reason };
        return requestsReopenRequest({ ...call, body }).unwrap();
      }
      case "wait": {
        const body = { answer: input.answer };
        return requestsWaitForRequestSender({ ...call, body }).unwrap();
      }
      case "decline": {
        const body = { answer: input.answer };
        return requestsDeclineRequest({ ...call, body }).unwrap();
      }
      case "reject": {
        const body = { answer: input.answer };
        return requestsRejectRequest({ ...call, body }).unwrap();
      }
      case "complete":
        return requestsCompleteRequest({
          ...call,
          body: { answer: input.answer },
        }).unwrap();
      case "approve":
        return requestsApproveRequest({
          ...call,
          body: { answer: input.answer },
        }).unwrap();
      default:
        return input satisfies never;
    }
  };
}

/** Whether somebody else did something after the page was opened. Their own steps
 * do not count: a note saved a moment ago must not block the answer. Another match or
 * a hand-over always counts: nothing says who did it. */
function changedByOthers(
  now: SenderRequestDetail,
  { items, seen, writer }: { items: string; seen: number; writer: string }
): boolean {
  if (itemsPrint(now) !== items) return true;
  return now.history.slice(seen).some((line) => line.actor_user_id !== writer);
}

export async function changeRequest(
  token: string,
  slug: string,
  id: string,
  input: ChangeRequest
): Promise<ActionResult> {
  const result = await write(token, slug, REQUEST_CONFLICT, async (orgId) => {
    const change = (step: ChangeRequest, team: string | null = null) =>
      orgRequest(
        token,
        orgId,
        senderRequestDetailSchema,
        operation(id, step, team)
      );
    let team: string | null = null;
    if ("seen" in input) {
      const now = await readRequest(token, orgId, id);
      if (changedByOthers(now, input)) throw new OpsApiError(409);
      ({ team } = now);
    }
    const changed = await change(input, team);
    if (
      input.change === "take" &&
      changed.state === "new" &&
      changed.steps.includes("start")
    ) {
      try {
        await change({ change: "start" });
      } catch {
        return { kind: "partial", message: TAKEN_NOT_STARTED };
      }
    }
    return { kind: "ok", message: "The request is changed." };
  });
  if (result.kind === "conflict" && result.message.startsWith(IN_CODES)) {
    return { kind: "conflict", message: REQUEST_CONFLICT };
  }
  return result;
}
