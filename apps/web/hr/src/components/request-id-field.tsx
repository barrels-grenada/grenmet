"use client";

import { useState } from "react";

/**
 * The id of this opened form, sent with it: the API stores one form for each
 * id, so sending again after a lost answer cannot store it twice. A new id from
 * the server is ignored while the form is open; `sent` keeps it without scripts.
 */
export function RequestIdField({
  requestId,
  sent,
}: {
  requestId: string;
  sent?: string;
}) {
  const [opened] = useState(sent || requestId);
  return <input name="request_id" type="hidden" value={opened} />;
}
