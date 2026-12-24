"use client";

import type { ReactNode } from "react";
import { usePageClock } from "@/lib/use-page-clock";

/** Retire server-rendered weather without fetching or extending the session. */
export function ValidUntil({
  children,
  end,
  expired,
  readAt,
}: Readonly<{
  children: ReactNode;
  end: string | null;
  expired: ReactNode;
  readAt: number;
}>) {
  const deadline = end === null ? Number.POSITIVE_INFINITY : Date.parse(end);
  const current = usePageClock(readAt, (now) => now < deadline);
  return current ? children : expired;
}
