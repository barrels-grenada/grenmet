"use client";

import { useSyncExternalStore } from "react";
import type { NoticeDates } from "@/lib/notices";
import { noticeState } from "@/lib/notices";

const MINUTE = 60_000;
const LABELS = { upcoming: "Not open yet", open: "Open", closed: "Closed" };

function everyMinute(onChange: () => void) {
  const timer = setInterval(onChange, MINUTE);
  return () => clearInterval(timer);
}

const thisMinute = () => Math.floor(Date.now() / MINUTE);
const notInTheBuild = () => null;

/**
 * Open or closed at the reader's own moment. The page is built once and read
 * for weeks, so the built page carries only the dates, never a stale status.
 */
export function NoticeStatus({ closes, closesTime, opens }: NoticeDates) {
  const minute = useSyncExternalStore(everyMinute, thisMinute, notInTheBuild);
  if (minute === null) {
    return null;
  }
  return (
    <p className="text-gaa-navy font-semibold">
      {LABELS[noticeState({ closes, closesTime, opens }, minute * MINUTE)]}
    </p>
  );
}
