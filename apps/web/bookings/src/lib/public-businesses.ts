// The home page's business list, from the public API through the generated
// client. Server only: it reads the server-side API address and the visitor
// headers. The visitor's own address travels with the call, so the API's rate
// limit (60 a minute) counts each visitor, not this server.

import "server-only";
import type {
  BookingPublicBusiness,
  BookingPublicBusinessPage,
} from "@barrelsgd/api-client";
import {
  bookingsListPublicBusinesses,
  createClient,
} from "@barrelsgd/api-client";
import { headers } from "next/headers";
import { env } from "@/env";
import type { ListingQuery } from "@/lib/business-listing-query";
import { redactRequest } from "@/lib/redact-request";
import { reportError } from "@/lib/report-error";
import { visitorHeaders } from "@/lib/visitor-headers";

/** The generated client, carrying this visitor's address for the rate limit. */
async function publicClient() {
  return createClient({
    baseURL: env.AUTH_API_URL,
    headers: visitorHeaders(
      await headers(),
      env.TRUSTED_WEB_SECRET,
      env.VISITOR_IP_PROXY_HOPS
    ),
  });
}

/**
 * One page of businesses that opted in. Null when the list cannot be loaded
 * right now; the failure is reported and the page says so, instead of failing.
 */
export async function getPublicBusinesses(
  query: ListingQuery
): Promise<BookingPublicBusinessPage | null> {
  try {
    const client = await publicClient();
    return await bookingsListPublicBusinesses({
      client,
      query: {
        q: query.q,
        category: query.category,
        type: query.type,
        page: query.page,
      },
    })
      .unwrap()
      .catch(redactRequest);
  } catch (error) {
    reportError(error, "bookings-home");
    return null;
  }
}

/**
 * At most this many pages are read for the sitemap and llms.txt, so one crawler
 * request stays well inside the API's per-visitor limit (60 a minute).
 */
export const DIRECTORY_MAX_PAGES = 10;

export interface PublicDirectory {
  /** What was read; null when not even the first page could be read. */
  readonly businesses: BookingPublicBusiness[] | null;
  /** True only when every page was read, so the answer may be cached. */
  readonly complete: boolean;
}

/**
 * Every business that opted in to the public list, page by page, for the
 * sitemap and llms.txt. A failure is reported; the pages read before it are
 * kept but the result is marked incomplete so no cache keeps it.
 */
export async function getAllPublicBusinesses(
  area: string
): Promise<PublicDirectory> {
  const businesses: BookingPublicBusiness[] = [];
  try {
    const client = await publicClient();
    for (let page = 1; page <= DIRECTORY_MAX_PAGES; page++) {
      const result = await bookingsListPublicBusinesses({
        client,
        query: { page },
      })
        .unwrap()
        .catch(redactRequest);
      businesses.push(...result.items);
      if (!result.has_more) {
        return { businesses, complete: true };
      }
    }
    reportError(
      new Error(
        `Public business list is longer than ${DIRECTORY_MAX_PAGES} pages`
      ),
      area
    );
    return { businesses, complete: false };
  } catch (error) {
    reportError(error, area);
    // Keep what was read: a later page failing still lists the earlier ones.
    return {
      businesses: businesses.length > 0 ? businesses : null,
      complete: false,
    };
  }
}
