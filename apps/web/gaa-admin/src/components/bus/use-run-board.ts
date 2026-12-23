"use client";

import type { RunBoard } from "@barrelsgd/api-client";
import {
  useAuthGetEffectiveAccess,
  useTransportListRunBoard,
} from "@barrelsgd/api-client";
import { useEffect, useState } from "react";
import type { BoardAge } from "@/lib/transport/runs";
import { boardAge } from "@/lib/transport/runs";

const REFRESH_MS = 30_000;
const TICK_MS = 5000;

/** What the server read for the first view, and when. */
export interface FirstBoard {
  board: RunBoard;
  checkedAt: number;
}

export interface LiveBoard {
  age: BoardAge;
  board: RunBoard;
  checkedAt: number;
  /** The server took the right to read the board away. */
  forbidden: boolean;
  now: number;
  refresh: () => void;
  refreshing: boolean;
}

function statusOf(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const { response, status } = error as {
    response?: { status?: number };
    status?: number;
  };
  return status ?? response?.status;
}

/** The clock of the page; the first render uses the server's reading time. */
function useNow(start: number): number {
  const [now, setNow] = useState(start);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const timer = setInterval(tick, TICK_MS);
    // A tab that was hidden or a laptop that slept shows its real age at once.
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);
  return now;
}

/**
 * The board of `day` (null: today, which moves on at midnight in Grenada). It
 * asks again every 30 seconds and always knows how old its answer is.
 */
export function useRunBoard(day: string | null, first: FirstBoard): LiveBoard {
  const query = useTransportListRunBoard(
    day === null ? {} : { query: { day } },
    {
      query: {
        // Offline must fail, not wait silently behind a board that looks fresh.
        networkMode: "always",
        refetchInterval: REFRESH_MS,
        refetchOnMount: "always",
        refetchOnReconnect: true,
        refetchOnWindowFocus: "always",
        retry: false,
      },
    }
  );
  const now = useNow(first.checkedAt);
  // The server's answer stays out of the query cache: on the server that cache
  // is shared by every request, so it would show one visitor's board to the
  // next. The newer of the two answers counts.
  const asked =
    query.data && query.dataUpdatedAt >= first.checkedAt ? query.data : null;
  const checkedAt = asked ? query.dataUpdatedAt : first.checkedAt;
  const failed = query.isError && query.errorUpdatedAt >= checkedAt;
  return {
    age: boardAge(checkedAt, now, failed),
    board: asked ?? first.board,
    checkedAt,
    forbidden: failed && statusOf(query.error) === 403,
    now: Math.max(now, checkedAt),
    refresh: () => {
      query.refetch();
    },
    refreshing: query.isFetching,
  };
}

/**
 * Whether to show the driver controls; false until the rights have loaded. The
 * API reads the grant without an assignment scope, so match the all-scope keys.
 */
export function useCanSetDrivers(): boolean {
  const { data } = useAuthGetEffectiveAccess();
  return (
    data?.is_superuser === true ||
    data?.all_scope_permission_keys?.includes("transport.dispatch.manage") ===
      true
  );
}
