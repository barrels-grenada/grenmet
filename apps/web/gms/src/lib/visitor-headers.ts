// The visitor address a Next server forwards to the API so rate limits key on
// the visitor, not on this server. Shared logic: @barrelsgd/api-client/visitor.
// Server only: never import in client code.

import type { HeaderReader } from "@barrelsgd/api-client/visitor";
import {
  visitorAddress as sharedVisitorAddress,
  visitorHeaders as sharedVisitorHeaders,
} from "@barrelsgd/api-client/visitor";
import { isCloudflareWorker } from "@/lib/runtime";

export function visitorAddress(
  incoming: HeaderReader,
  hops = 1
): string | null {
  return sharedVisitorAddress(incoming, hops, isCloudflareWorker());
}

export function visitorHeaders(
  incoming: HeaderReader,
  secret: string | undefined,
  hops = 1
): Record<string, string> {
  return sharedVisitorHeaders(incoming, secret, hops, isCloudflareWorker());
}
