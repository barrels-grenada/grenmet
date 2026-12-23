"use server";

import type { NoticeCreate } from "@barrelsgd/api-client";
import {
  noticeCreateSchema,
  noticeSentPublicSchema,
  notificationsSendNotificationNotice,
} from "@barrelsgd/api-client";
import { isStepUpRequired } from "@/components/users/superuser-action-error";
import { noticeClient, noticeFailure, SIGN_IN } from "./notice-api";
import { MESSAGE_LIMIT } from "./notice-limits";

export async function sendNotice(organisationId: string, draft: NoticeCreate) {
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
    const client = await noticeClient();
    if (!client) return { error: SIGN_IN };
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
