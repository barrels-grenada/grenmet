"use client";

import { useSyncExternalStore } from "react";
import type { Progress } from "@/lib/progress";
import {
  EMPTY_PROGRESS,
  readProgress,
  subscribeProgress,
} from "@/lib/progress";

const onServer = () => EMPTY_PROGRESS;

/** This browser's progress; empty in the built page, then filled in. */
export function useProgress(): Progress {
  return useSyncExternalStore(subscribeProgress, readProgress, onServer);
}
