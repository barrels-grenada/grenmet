import { checkSignIn } from "@barrelsgd/admin-kit/lib/session-lock";
import { notSentMessage, refuseWhenOffline } from "@barrelsgd/ui/lib/not-sent";
import {
  MutationCache,
  onlineManager,
  QueryCache,
  QueryClient,
} from "@tanstack/react-query";
import { toast } from "sonner";
import { PAGE_ACCOUNT_STATUS } from "@/lib/page-account";

const NOT_SENT_TOAST = "not-sent";

function statusOf(error: unknown): number | undefined {
  const { status } = (error ?? {}) as { status?: unknown };
  return typeof status === "number" ? status : undefined;
}

/** Refused because of who is signed in: asking again changes nothing. */
const isSignInFailure = (error: unknown) =>
  statusOf(error) === 401 || statusOf(error) === PAGE_ACCOUNT_STATUS;

/** The page's `SignInWatch` covers it when its person is away, so nothing typed is lost. */
function onError(error: unknown) {
  if (isSignInFailure(error)) checkSignIn();
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    queryCache: new QueryCache({ onError }),
    mutationCache: new MutationCache({
      // Runs before the call of every mutation: what it throws ends the press.
      onMutate: () => {
        refuseWhenOffline(onlineManager.isOnline());
        toast.dismiss(NOT_SENT_TOAST);
      },
      onError: (error) => {
        onError(error);
        const words = notSentMessage(error);
        if (words) toast.error(words, { duration: 15_000, id: NOT_SENT_TOAST });
      },
    }),
    defaultOptions: {
      queries: {
        staleTime: 60_000,
        refetchOnWindowFocus: false,
        // Nobody asked for it, so it must not count as activity (#2915).
        refetchOnReconnect: false,
        retry: (failures, error) => !isSignInFailure(error) && failures < 1,
      },
      mutations: {
        // The default holds a press without signal and sends it by itself when the
        // network returns. A mutation that retried would be sent twice.
        networkMode: "always",
        retry: false,
      },
    },
  });
}
