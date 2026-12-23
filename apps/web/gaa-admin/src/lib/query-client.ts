import {
  lostConnectionMessage,
  refuseWhenOffline,
} from "@barrelsgd/ui/lib/lost-connection";
import {
  MutationCache,
  onlineManager,
  QueryCache,
  QueryClient,
} from "@tanstack/react-query";
import { toast } from "sonner";
import { signOut } from "@/lib/auth";

function getErrorDetail(error: unknown): string | null {
  if (!error || typeof error !== "object") return null;

  const candidate = error as {
    detail?: unknown;
    data?: unknown;
    message?: unknown;
    response?: { data?: unknown };
  };

  const responseData = candidate.data ?? candidate.response?.data;
  let detail: string | null = null;
  if (typeof candidate.detail === "string") {
    detail = candidate.detail;
  } else if (
    typeof responseData === "object" &&
    responseData !== null &&
    typeof (responseData as { detail?: unknown }).detail === "string"
  ) {
    detail = (responseData as { detail?: string }).detail ?? null;
  }

  if (detail) return detail;

  return typeof candidate.message === "string" ? candidate.message : null;
}

function isAuthFailure(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as { status?: number; response?: { status?: number } };
  const status = e.status ?? e.response?.status;

  if (status === 401) return true;
  if (status !== 403) return false;

  const detail = getErrorDetail(error)?.toLowerCase();
  if (!detail) return false;

  return (
    detail.includes("could not validate credentials") ||
    detail.includes("invalid token")
  );
}

function handleAuthFailure(): void {
  signOut();
}

const queryCache = new QueryCache({
  onError: (error) => {
    if (isAuthFailure(error)) handleAuthFailure();
  },
});

const LOST_TOAST = "lost-connection";

/** Mutation `meta` of a page that says a lost connection in its own words. */
export const SAYS_LOST_ITSELF = { saysLostItself: true };

const mutationCache = new MutationCache({
  // Runs before the call of every mutation: what it throws ends the press.
  onMutate: () => refuseWhenOffline(onlineManager.isOnline()),
  // A press that went through ends the message about the one that did not.
  onSuccess: () => {
    toast.dismiss(LOST_TOAST);
  },
  onError: (error, _variables, _result, mutation) => {
    if (isAuthFailure(error)) handleAuthFailure();
    // Said here for every page; one toast also for many presses.
    const lost = lostConnectionMessage(error);
    if (lost && !mutation.meta?.saysLostItself) {
      toast.error(lost, { duration: 15_000, id: LOST_TOAST });
    }
  },
});

export const queryClient = new QueryClient({
  queryCache,
  mutationCache,
  defaultOptions: {
    queries: {
      staleTime: 60 * 1000,
      refetchOnWindowFocus: false,
      retry: (failureCount, error) => {
        if (isAuthFailure(error)) return false;
        return failureCount < 1;
      },
    },
    mutations: {
      // The default "online" holds a press without signal and sends it by itself
      // when the network returns. A mutation that retried would be sent twice.
      networkMode: "always",
      retry: false,
    },
  },
});
