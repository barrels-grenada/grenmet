"use client";

import { useAuthGetEffectiveAccess } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import Link from "next/link";

export function SendNoticeLink() {
  const { data, isError } = useAuthGetEffectiveAccess();
  const allowed =
    data?.is_superuser ||
    data?.all_scope_permission_keys?.includes("notifications.notice.send");
  if (isError || !allowed) return null;

  return (
    <Button render={<Link href="/notifications/send" prefetch={false} />}>
      Send a notice
    </Button>
  );
}
