import type { CarparkVisitorView } from "@barrelsgd/api-client";
import {
  carparkListPublicCarParks,
  carparkVisitorListSchema,
  ResponseError,
} from "@barrelsgd/api-client";
import { CONTACT_SITE_KEY } from "@/lib/contact";

const TIME_LIMIT_MS = 15_000;

/** The car parks the airport shows; none when it does not use Barrels Parking. */
export async function loadCarParks(
  apiUrl: string
): Promise<readonly CarparkVisitorView[]> {
  try {
    const answer = await carparkListPublicCarParks({
      baseURL: apiUrl,
      path: { site_key: CONTACT_SITE_KEY },
      signal: AbortSignal.timeout(TIME_LIMIT_MS),
    }).unwrap();
    return carparkVisitorListSchema.parse(answer).car_parks;
  } catch (error) {
    if (error instanceof ResponseError && error.status === 404) {
      return [];
    }
    throw error;
  }
}
