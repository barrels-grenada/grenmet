import { refuseWhenOffline } from "@barrelsgd/ui/lib/lost-connection";
import {
  MutationCache,
  onlineManager,
  QueryClient,
} from "@tanstack/react-query";

/**
 * The client of a panel that saves in the browser. A press without signal fails
 * at once: React Query's default would hold it and send it by itself later.
 */
export function createPanelQueryClient(): QueryClient {
  return new QueryClient({
    mutationCache: new MutationCache({
      onMutate: () => refuseWhenOffline(onlineManager.isOnline()),
    }),
    defaultOptions: { mutations: { networkMode: "always", retry: false } },
  });
}
