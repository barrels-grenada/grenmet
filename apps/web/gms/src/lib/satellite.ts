import "server-only";
import type { PublicSatelliteImage } from "@barrelsgd/api-client";
import { publicSatelliteLatestSchema } from "@barrelsgd/api-client";
import { endpoint } from "@/lib/products";
import { reportReadError } from "@/lib/report-read-error";
import { sharedRead } from "@/lib/shared-read";

export type SatelliteResult =
  | { status: "ok"; images: PublicSatelliteImage[] }
  | { status: "unavailable"; images: [] };

const MODEL_SOURCE = "ECMWF";

/** Latest GOES images and ECMWF maps from FastAPI. "unavailable" is never presented as "none". */
export function fetchSatelliteLatest(): Promise<SatelliteResult> {
  return sharedRead("satellite", readSatelliteLatest, {
    isGood: ({ status }) => status === "ok",
  });
}

async function readSatelliteLatest(): Promise<SatelliteResult> {
  try {
    const response = await fetch(endpoint("latest", "wxwatch"), {
      cache: "no-store",
      credentials: "omit",
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return { status: "unavailable", images: [] };
    const parsed = publicSatelliteLatestSchema.safeParse(await response.json());
    if (!parsed.success) {
      reportReadError(parsed.error, "gms-satellite-contract");
      return { status: "unavailable", images: [] };
    }
    return {
      status: "ok",
      images: parsed.data.images,
    };
  } catch (error) {
    reportReadError(error, "gms-satellite");
    return { status: "unavailable", images: [] };
  }
}

/** The site's own URL for an image, so the browser never needs the API host. */
export function satelliteImageSrc(image: Pick<PublicSatelliteImage, "id">) {
  return `/api/satellite/${image.id}`;
}

/** Wider than this is a full-size original of 10 to 30 MB: linked, never drawn in a page. */
const MAX_WEB_WIDTH = 2000;

export function isWebSize(image: Pick<PublicSatelliteImage, "width">) {
  return typeof image.width === "number" && image.width <= MAX_WEB_WIDTH;
}

/** NOAA names a picture by its channel; readers get what it shows, clouds first. */
const VIEWS: readonly [RegExp, string][] = [
  [/GEOCOLOR/iu, "Clouds in true colour"],
  [/taw[- ]13/iu, "Cloud tops in infrared"],
  [/Dust/iu, "Saharan dust"],
  [/GLM|EXTENT/iu, "Lightning"],
  [/AirMass/iu, "Air mass"],
  [/taw[- ]02/iu, "Visible clouds"],
  [/taw[- ]08/iu, "Water vapour, high up"],
  [/taw[- ]09/iu, "Water vapour, middle levels"],
  [/taw[- ]10/iu, "Water vapour, lower levels"],
];

const viewIndex = (title: string) => {
  const index = VIEWS.findIndex(([pattern]) => pattern.test(title));
  return index === -1 ? VIEWS.length : index;
};

export function satelliteTitle(title: string): string {
  return VIEWS[viewIndex(title)]?.[1] ?? title;
}

/** What to look for in a view, in one or two sentences; null when we have none. */
const READINGS: readonly [RegExp, string][] = [
  [
    /GEOCOLOR/iu,
    "By day, about what you would see from space. At night low cloud is tinted blue, and the city lights are drawn in.",
  ],
  [
    /taw[- ]13/iu,
    "Works day and night. The coloured patches are the highest, coldest cloud tops: the strongest showers and thunderstorms.",
  ],
  [
    /Dust/iu,
    "Saharan dust shows in pink and magenta. Thick, high cloud is dark red.",
  ],
  [
    /GLM|EXTENT/iu,
    "Flashes seen from above, in the clouds and to the ground. Brighter means more of them.",
  ],
];

export function satelliteReading(title: string): string | null {
  return READINGS.find(([pattern]) => pattern.test(title))?.[1] ?? null;
}

/** The satellite pictures only, clouds first. */
export function satelliteViews(
  images: PublicSatelliteImage[]
): PublicSatelliteImage[] {
  return images
    .filter(({ source }) => source !== MODEL_SOURCE)
    .sort((a, b) => viewIndex(a.title) - viewIndex(b.title));
}

const isModelMap = (image: PublicSatelliteImage, kind: "waves" | "wind") =>
  image.source === MODEL_SOURCE &&
  image.product.startsWith(
    kind === "wind" ? "medium-wind-10m" : "medium-swh-mwd"
  );

/** What stands where a picture will be, while its feed is still to come. */
const TO_COME = {
  satellite:
    "Satellite pictures will appear here once their feed is connected.",
  waves: "A wave map will appear here once its feed is connected.",
  wind: "A wind map will appear here once its feed is connected.",
} as const;

/**
 * The sentence for a feed that has never sent a picture, else null. A list that could
 * not be read, or a picture that is too old or too large to show, is a fault of now: the
 * page then says "not available right now", never that something is still to come.
 */
export function feedToCome(
  { images, status }: SatelliteResult,
  kind: keyof typeof TO_COME
): string | null {
  const sent =
    kind === "satellite"
      ? satelliteViews(images).length > 0
      : images.some((image) => isModelMap(image, kind));
  return status === "ok" && !sent ? TO_COME[kind] : null;
}

/** A model map older than this no longer shows the present: nothing is drawn. */
const MODEL_MAP_MAX_AGE_MS = 9 * 3_600_000;

/** The ECMWF map of the wind or the waves for the present hours, if it is fresh. */
export function modelMap(
  images: PublicSatelliteImage[],
  kind: "waves" | "wind",
  now: Date = new Date()
): PublicSatelliteImage | null {
  return (
    images.find(
      (image) =>
        isModelMap(image, kind) &&
        now.getTime() - Date.parse(image.observed_at) <= MODEL_MAP_MAX_AGE_MS
    ) ?? null
  );
}
