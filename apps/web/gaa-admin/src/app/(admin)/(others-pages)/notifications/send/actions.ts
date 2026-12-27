"use server";

import type { NoticeCreate } from "@barrelsgd/api-client";
import {
  noticeCreateSchema,
  noticeSentPublicSchema,
  notificationsSendNotificationNotice,
} from "@barrelsgd/api-client";
import { isStepUpRequired } from "@/components/users/superuser-action-error";
import { otherAccount, PAGE_OUT_OF_DATE } from "@/lib/request-guards";
import { noticeFailure, noticeSession, SIGN_IN } from "./notice-api";
import { MESSAGE_LIMIT } from "./notice-limits";

/** `account` is the one that the page was opened for: nobody else sends its notice. */
export async function sendNotice(
  organisationId: string,
  draft: NoticeCreate,
  account: string
) {
  const parsed = noticeCreateSchema.safeParse(draft);
  if (
    typeof organisationId !== "string" ||
    !organisationId.trim() ||
    !parsed.success ||
    !parsed.data.title.trim() ||
    !parsed.data.message.trim() ||
    parsed.data.message.length > MESSAGE_LIMIT
  ) {
    return { error: "Check the organisation, title and message." };
  }
  const { department_id, role } = parsed.data;
  if (
    (department_id != null) === (role != null) ||
    !(department_id ?? role)?.trim()
  ) {
    return { error: "Choose one department or role." };
  }

  try {
    const session = await noticeSession();
    if (!session) return { error: SIGN_IN };
    const { client, user } = session;
    if (!account || typeof account !== "string") {
      return { error: PAGE_OUT_OF_DATE };
    }
    const other = otherAccount(account, user);
    if (other) return { error: other.detail, signedIn: other.signed_in };
    const sent = await notificationsSendNotificationNotice({
      client,
      query: { organisation_id: organisationId },
      body: parsed.data,
    }).unwrap();
    return { sent: noticeSentPublicSchema.parse(sent) };
  } catch (error) {
    if (isStepUpRequired(error)) return { stepUp: true } as const;
    const refusal = noticeFailure(error, "send");
    if (refusal) return { error: refusal };
    return { uncertain: true } as const;
  }
}
