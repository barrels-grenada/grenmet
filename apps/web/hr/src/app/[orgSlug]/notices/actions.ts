"use server";

import type { NoticeTargetsPublic } from "@barrelsgd/api-client";
import { loadNoticeTargets, sendNotice } from "@/lib/hr-notices";
import type { NoticeDraft, NoticeState } from "@/lib/notice-state";
import {
  NOTICE_EMPTY,
  NOTICE_MESSAGE_MAX,
  NOTICE_TITLE_MAX,
  peopleLabel,
} from "@/lib/notice-state";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { requireSession } from "@/lib/session";

const NO_ACCESS =
  "You cannot send notices in this organisation. Nothing was sent.";
const NOT_LOADED =
  "We could not check the recipients just now. Nothing was sent. Try again.";

function text(data: FormData, key: string): string {
  const raw = data.get(key);
  // Browsers post a textarea's line breaks as CRLF; count them as one.
  return typeof raw === "string" ? raw.replaceAll("\r\n", "\n").trim() : "";
}

function findTarget(targets: NoticeTargetsPublic, value: string) {
  const split = value.indexOf(":");
  const kind = value.slice(0, split);
  const id = value.slice(split + 1);
  if (kind === "department") {
    const found = targets.departments.find((item) => item.id === id);
    return (
      found && {
        name: found.name,
        recipients: found.recipients,
        body: { department_id: found.id },
      }
    );
  }
  if (kind === "role") {
    const found = targets.roles.find((item) => item.key === id);
    return (
      found && {
        name: `everyone with the role ${found.name}`,
        recipients: found.recipients,
        body: { role: found.key },
      }
    );
  }
  return null;
}

function limitMessage(retryAfter: number | undefined): string {
  const start = "You have reached the limit of notices for one hour.";
  if (!retryAfter) {
    return `${start} This one was not sent. Try again later.`;
  }
  const minutes = Math.ceil(retryAfter / 60);
  const wait = minutes === 1 ? "1 minute" : `${minutes} minutes`;
  return `${start} This one was not sent. Try again in ${wait}.`;
}

/**
 * One action for both steps. `intent` is `review` (check and count), `send`
 * (after the confirmation) or `edit` (go back). The organisation comes from the
 * checked slug, and the target from the API's own list for this person, so a
 * forged value is refused before any write.
 */
export async function noticeAction(
  orgSlug: string,
  _previous: NoticeState,
  data: FormData
): Promise<NoticeState> {
  const session = await requireSession(`/${orgSlug}/notices`);
  const draft: NoticeDraft = {
    target: text(data, "target"),
    title: text(data, "title"),
    message: text(data, "message"),
  };
  const back = (error: string): NoticeState => ({
    step: "write",
    draft,
    error,
  });
  const intent = text(data, "intent");
  if (intent === "edit") {
    return back("");
  }
  if (intent === "new") {
    return { step: "write", draft: NOTICE_EMPTY, error: "" };
  }

  const access = await resolveOrganisationAccess(session.accessToken, orgSlug);
  if (access.state !== "granted") {
    return back(NO_ACCESS);
  }
  if (!(draft.target && draft.title && draft.message)) {
    return back("Choose who to send to, and write a subject and a message.");
  }
  if (
    draft.title.length > NOTICE_TITLE_MAX ||
    draft.message.length > NOTICE_MESSAGE_MAX
  ) {
    return back(
      `Keep the subject to ${NOTICE_TITLE_MAX} characters and the message to ${NOTICE_MESSAGE_MAX}.`
    );
  }
  const load = await loadNoticeTargets(
    session.accessToken,
    access.organisation.id
  );
  if (!load.ok) {
    return back(load.reason === "not-allowed" ? NO_ACCESS : NOT_LOADED);
  }
  const target = findTarget(load.targets, draft.target);
  if (!target) {
    return back(
      "That department or role is no longer in the list. Choose again."
    );
  }
  if (target.recipients === 0) {
    return back(
      "Nobody would receive this notice. Choose another department or role."
    );
  }
  if (intent !== "send") {
    return {
      step: "confirm",
      draft,
      targetName: target.name,
      recipients: target.recipients,
    };
  }

  const outcome = await sendNotice(
    session.accessToken,
    access.organisation.id,
    { title: draft.title, message: draft.message, ...target.body }
  );
  if (outcome.ok) {
    return {
      step: "sent",
      targetName: target.name,
      recipients: outcome.recipients,
    };
  }
  if (outcome.reason === "limit") {
    return back(limitMessage(outcome.retryAfter));
  }
  if (outcome.reason === "refused") {
    return back(`${outcome.message}. Nothing was sent.`);
  }
  return back(
    `We could not confirm that this notice was sent to ${peopleLabel(target.recipients)}. Before you send it again, check with someone who should have received it, so nobody gets it twice.`
  );
}
