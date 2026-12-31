"use client";

import type { RunBoard } from "@barrelsgd/api-client";
import {
  createClient,
  useAuthGetEffectiveAccess,
  useTransportListRunBoard,
} from "@barrelsgd/api-client";
import { useSessionUser } from "@barrelsgd/auth";
import { useEffect, useState } from "react";
import { BACKGROUND_READ } from "@/lib/background-request";
import { PAGE_ACCOUNT_HEADER } from "@/lib/page-account";
import type { BoardAge } from "@/lib/transport/runs";
import { boardAge } from "@/lib/transport/runs";

const REFRESH_MS = 30_000;
const TICK_MS = 5000;

/** The base of each board's own client. */
export const boardClient = createClient({
  baseURL: "",
  credentials: "same-origin",
  throwOnError: true,
});

/**
 * An unattended board must not keep its session alive (#2915), and must not go on with
 * the rights of somebody who signs in later, so it names who opened it. The generated
 * call takes no headers, so the board reads through a client of its own that says both.
 */
function clientFor(account: string) {
  const client = createClient(boardClient.getConfig());
  client.interceptors.request.use((request) => ({
    ...request,
    headers: {
      ...request.headers,
      ...BACKGROUND_READ,
      [PAGE_ACCOUNT_HEADER]: account,
    },
  }));
  return client;
}

export interface LiveBoard {
  age: BoardAge;
  board: RunBoard;
  /** When the API read the board, by the API's own clock. */
  checkedAt: number;
  /** The server took the right to read the board away. */
  forbidden: boolean;
  /** The API's clock now: its reading time and what has passed here since. */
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

/** When the page opened and the time now, on this device; null on the server. */
function useDeviceClock(): { now: number; openedAt: number } | null {
  const [time, setTime] = useState<{ now: number; openedAt: number } | null>(
    null
  );
  useEffect(() => {
    const tick = () => {
      const now = Date.now();
      setTime((before) => ({ now, openedAt: before?.openedAt ?? now }));
    };
    tick();
    const timer = setInterval(tick, TICK_MS);
    // A tab that was hidden or a laptop that slept shows its real age at once.
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);
  return time;
}

/**
 * The board of `day` (null: today, which moves on at midnight in Grenada). It
 * asks again every 30 seconds and always knows how old its answer is.
 */
export function useRunBoard(day: string | null, first: RunBoard): LiveBoard {
  const { id } = useSessionUser();
  const [client] = useState(() => clientFor(id));
  const query = useTransportListRunBoard(
    day === null ? {} : { query: { day } },
    {
      client: { client },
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
  const device = useDeviceClock();
  // The server's answer stays out of the query cache: on the server that cache
  // is shared by every request, so it would show one visitor's board to the
  // next. The newer of the two answers counts, by the API's clock.
  const firstAt = Date.parse(first.checkedAt);
  const asked =
    query.data && Date.parse(query.data.checkedAt) >= firstAt
      ? query.data
      : null;
  const board = asked ?? first;
  const checkedAt = Date.parse(board.checkedAt);
  // The age is what has passed on this device, so a wrong clock cannot make a
  // board look new. A page brought back later still counts its first reading.
  const receivedAt = asked
    ? query.dataUpdatedAt
    : Math.min(device?.openedAt ?? firstAt, firstAt);
  const passed = device ? Math.max(0, device.now - receivedAt) : 0;
  const failed = query.isError && query.errorUpdatedAt >= receivedAt;
  return {
    age: boardAge(passed, failed),
    board,
    checkedAt,
    forbidden: failed && statusOf(query.error) === 403,
    now: checkedAt + passed,
    refresh: () => {
      query.refetch();
    },
    refreshing: query.isFetching,
  };
}

/**
 * Whether to show what the office can do with a run; false until the rights
 * have loaded. The API reads the grant without an assignment scope, so match
 * the all-scope keys.
 */
export function useCanDispatch(): boolean {
  const { data } = useAuthGetEffectiveAccess();
  return (
    data?.is_superuser === true ||
    data?.all_scope_permission_keys?.includes("transport.dispatch.manage") ===
      true
  );
}
