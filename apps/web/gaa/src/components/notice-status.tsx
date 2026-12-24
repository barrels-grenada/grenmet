"use client";

import { useSyncExternalStore } from "react";
import type { NoticeDates } from "@/lib/notices";
import { noticeState, watchNotice } from "@/lib/notices";

const LABELS = { upcoming: "Not open yet", open: "Open", closed: "Closed" };

const notInTheBuild = () => null;

/**
 * Open or closed at the reader's own moment. The page is built once and read
 * for weeks, so the built page carries only the dates, never a stale status.
 */
export function NoticeStatus({ closes, closesTime, opens }: NoticeDates) {
  const dates = { closes, closesTime, opens };
  const state = useSyncExternalStore(
    (onChange) => watchNotice(dates, onChange),
    () => noticeState(dates, Date.now()),
    notInTheBuild
  );
  return state ? (
    <p className="text-gaa-navy font-semibold">{LABELS[state]}</p>
  ) : null;
}
