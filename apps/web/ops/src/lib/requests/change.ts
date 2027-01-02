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
import { readRequest } from "@/lib/requests/load";

/** Said for a 409; the API's own sentence goes first where it says more. */
export const REQUEST_CONFLICT =
  "This request changed after you opened it, so nothing was done. Look at it again first.";
export const TAKEN_NOT_STARTED =
  "The request is yours, but it is not marked as started. Read the page again.";
/** Sentences of FastAPI for a program: a state in codes (`transitions.py`), or that
 * `seen` no longer fits (`service.CHANGED`). */
const IN_CODES =
  /^(?:A request that is |The request changed after it was read)/u;

type Client = Parameters<Parameters<typeof orgRequest>[3]>[0];

function operation(id: string, input: ChangeRequest, team: string | null) {
  const path = { request_id: safeId(id) };
  return (client: Client): Promise<unknown> => {
    const call = { client, path };
    switch (input.change) {
      case "start": {
        const body = { seen: seenOf(input) };
        return requestsStartRequest({ ...call, body }).unwrap();
      }
      case "take": {
        const body = {
          assignee_user_id: input.writer,
          team,
          seen: seenOf(input),
        };
        return requestsAssignRequest({ ...call, body }).unwrap();
      }
      case "assign": {
        const { assignee_user_id, team: chosen } = input;
        const body = { assignee_user_id, team: chosen, seen: seenOf(input) };
        return requestsAssignRequest({ ...call, body }).unwrap();
      }
      case "note": {
        const { opened_at, request, text } = input;
        return requestsCreateRequestNote({
          ...call,
          body: { opened_at, text },
          headers: onceHeaders(request),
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
    const change = (step: ChangeRequest, team: string | null = null) =>
      orgRequest(
        token,
        orgId,
        senderRequestDetailSchema,
        operation(id, step, team)
      );
    let team: string | null = null;
    // Taking a request keeps its team, which the API would otherwise clear.
    if (input.change === "take") {
      ({ team } = await readRequest(token, orgId, id));
    }
    const changed = await change(input, team);
    if (
      input.change === "take" &&
      // A colleague can take it over before this answer is read.
      changed.assignee_user_id === input.writer &&
      changed.state === "new" &&
      changed.steps.includes("start")
    ) {
      try {
        await orgRequest(token, orgId, senderRequestDetailSchema, (client) =>
          requestsStartRequest({
            client,
            path: { request_id: safeId(id) },
            // As it was right after taking it: a colleague can be quicker.
            body: {
              seen: {
                collected_item_ids: changed.collected_item_ids,
                found_item_ids: changed.found_item_ids,
                history: changed.history.length,
              },
            },
          }).unwrap()
        );
      } catch {
        return { kind: "partial", message: TAKEN_NOT_STARTED };
      }
    }
    return { kind: "ok", message: "The request is changed." };
  });
  if (result.kind === "conflict" && IN_CODES.test(result.message)) {
    return { kind: "conflict", message: REQUEST_CONFLICT };
  }
  return result;
}
