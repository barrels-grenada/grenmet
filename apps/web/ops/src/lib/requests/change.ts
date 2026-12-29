import "server-only";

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
import { orgRequest, safeId } from "@/lib/api";
import { onceHeaders } from "@/lib/once";
import { write } from "@/lib/org-calls";
import type { ChangeRequest } from "@/lib/requests/inputs";
import { seenOf } from "@/lib/requests/inputs";

/** Said for a 409; the API's own sentence goes first where it says more. */
export const REQUEST_CONFLICT =
  "This request changed after you opened it, so nothing was done. Look at it again first.";
/** Sentences of FastAPI for a program: a state in codes (`transitions.py`), or that
 * `seen` no longer fits (`service.CHANGED`). */
const IN_CODES =
  /^(?:A request that is |The request changed after it was read)/u;

type Client = Parameters<Parameters<typeof orgRequest>[3]>[0];

function operation(id: string, input: ChangeRequest) {
  const path = { request_id: safeId(id) };
  return (client: Client): Promise<unknown> => {
    const call = { client, path };
    switch (input.change) {
      case "start": {
        const { assignee_user_id } = input;
        const body = { seen: { ...seenOf(input), assignee_user_id } };
        return requestsStartRequest({ ...call, body }).unwrap();
      }
      case "take": {
        const body = { take: true, seen: seenOf(input) };
        return requestsAssignRequest({ ...call, body }).unwrap();
      }
      case "assign": {
        const { assignee_user_id, team: chosen } = input;
        const body = { assignee_user_id, team: chosen, seen: seenOf(input) };
        return requestsAssignRequest({ ...call, body }).unwrap();
      }
      case "note": {
        const body = { text: input.text, opened_at: input.opened_at };
        return requestsCreateRequestNote({
          ...call,
          body,
          headers: onceHeaders(input.request),
        }).unwrap();
      }
      case "reopen": {
        const body = { reason: input.reason, seen: seenOf(input) };
        return requestsReopenRequest({ ...call, body }).unwrap();
      }
      case "wait": {
        const body = { answer: input.answer, seen: seenOf(input) };
        return requestsWaitForRequestSender({ ...call, body }).unwrap();
      }
      case "decline": {
        const body = { answer: input.answer, seen: seenOf(input) };
        return requestsDeclineRequest({ ...call, body }).unwrap();
      }
      case "reject": {
        const body = { answer: input.answer, seen: seenOf(input) };
        return requestsRejectRequest({ ...call, body }).unwrap();
      }
      case "complete":
        return requestsCompleteRequest({
          ...call,
          body: { answer: input.answer, seen: seenOf(input) },
        }).unwrap();
      case "approve":
        return requestsApproveRequest({
          ...call,
          body: { answer: input.answer, seen: seenOf(input) },
        }).unwrap();
      default:
        return input satisfies never;
    }
  };
}

export async function changeRequest(
  token: string,
  slug: string,
  id: string,
  input: ChangeRequest
): Promise<ActionResult> {
  const result = await write(token, slug, REQUEST_CONFLICT, async (orgId) => {
    await orgRequest(
      token,
      orgId,
      senderRequestDetailSchema,
      operation(id, input)
    );
    return { kind: "ok", message: "The request is changed." };
  });
  if (result.kind === "conflict" && IN_CODES.test(result.message)) {
    return { kind: "conflict", message: REQUEST_CONFLICT };
  }
  return result;
}
