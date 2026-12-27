import { notSentMessage, refuseWhenOffline } from "@barrelsgd/ui/lib/not-sent";
import {
  MutationCache,
  onlineManager,
  QueryCache,
  QueryClient,
} from "@tanstack/react-query";
import { toast } from "sonner";
import { signOut } from "@/lib/auth";
import { pageAccountReason } from "@/lib/page-account";
import { waitForAccount, waitsForItsAccount } from "@/lib/page-account-client";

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
  if (waitsForItsAccount()) return;
  signOut();
}

const OTHER_ACCOUNT_TOAST = "other-account";

/** How often a call was refused because of the account of its page. */
let refusals = 0;
/** Where and when a change was sent; its answer can come on another page. */
const sent = new WeakMap<object, { path: string; refusals: number }>();

/** Has the page wait for its person: what was typed there is nowhere else. */
function waitAfterRefusal(path = window.location.pathname): void {
  refusals += 1;
  if (path === window.location.pathname) waitForAccount(true, path);
}

/** A change went through, so the person of the page is signed in again. */
function endWaiting(change: object): void {
  // An answer to a change from before the refusal says nothing about it.
  if (sent.get(change)?.refusals === refusals) waitForAccount(false);
}

const queryCache = new QueryCache({
  onError: (error) => {
    if (isAuthFailure(error)) handleAuthFailure();
    // Said here for every page; one toast also for many reads.
    const reason = pageAccountReason(error);
    if (reason) {
      waitAfterRefusal();
      toast.error(reason, { duration: 15_000, id: OTHER_ACCOUNT_TOAST });
    }
  },
});

const NOT_SENT_TOAST = "not-sent";

const mutationCache = new MutationCache({
  // Runs before the call of every mutation: what it throws ends the press.
  onMutate: (_variables, mutation) => {
    refuseWhenOffline(onlineManager.isOnline());
    sent.set(mutation, { path: window.location.pathname, refusals });
    // This press goes out: "not sent" would be read as said about it.
    toast.dismiss(NOT_SENT_TOAST);
  },
  onSuccess: (_data, _variables, _result, mutation) => endWaiting(mutation),
  onError: (error, _variables, _result, mutation) => {
    if (isAuthFailure(error)) handleAuthFailure();
    if (pageAccountReason(error)) waitAfterRefusal(sent.get(mutation)?.path);
    // Said here for every page; one toast also for many presses.
    const words = notSentMessage(error);
    if (words) toast.error(words, { duration: 15_000, id: NOT_SENT_TOAST });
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
        // Neither changes by asking again.
        if (isAuthFailure(error) || pageAccountReason(error)) return false;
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
