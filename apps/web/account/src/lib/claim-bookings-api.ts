import "server-only";
import type { BookingClaimableList } from "@barrelsgd/api-client";
import { bookingClaimableListSchema } from "@barrelsgd/api-client";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import { MAX_CLAIM } from "@/lib/claim-bookings";

/**
 * Past guest bookings the signed-in person can claim, read on the server with
 * their app token. Any failure throws; the page decides what to show.
 */
export function getClaimableBookings(
  accessToken: string
): Promise<BookingClaimableList> {
  return authApiFetch(
    getAuthConfig(),
    `/bookings/me/claimable?${new URLSearchParams({ size: String(MAX_CLAIM) })}`,
    {
      parse: (payload: unknown) => bookingClaimableListSchema.parse(payload),
    },
    { accessToken }
  );
}
