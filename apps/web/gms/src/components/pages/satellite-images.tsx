import type { PublicSatelliteImage } from "@barrelsgd/api-client";
import Image from "next/image";
import { PlaceholderNotice } from "@/components/pages/placeholder-notice";
import { UnavailableNotice } from "@/components/pages/unavailable-notice";
import { postedLabel } from "@/lib/clock";
import { isSatelliteStale } from "@/lib/freshness";
import {
  isWebSize,
  satelliteImageSrc,
  satelliteReading,
  satelliteTitle,
  satelliteViews,
} from "@/lib/satellite";

/** One picture with what it shows, when it was taken and what to look for. */
export function SatelliteFigure({
  image,
  now = new Date(),
}: {
  image: PublicSatelliteImage;
  now?: Date;
}) {
  const reading = satelliteReading(image.title);
  return (
    <figure className="flex flex-col gap-1.5">
      <Image
        alt={`Satellite view: ${satelliteTitle(image.title)}`}
        className="rounded-gm-card h-auto w-full"
        height={image.height ?? 600}
        src={satelliteImageSrc(image)}
        unoptimized
        width={image.width ?? 800}
      />
      <figcaption className="text-body-sm leading-body-sm flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <span className="text-gm-heading text-body-base leading-body-base font-bold">
          {satelliteTitle(image.title)}
        </span>
        <span className="text-gm-text-secondary">
          {postedLabel(image.observed_at, now)}
        </span>
        {reading && (
          <span className="text-body leading-body text-gm-text-secondary max-w-prose basis-full text-pretty">
            {reading}
          </span>
        )}
        {isSatelliteStale(image.observed_at, now) && (
          <span className="text-gm-text-secondary basis-full" role="status">
            More than 30 minutes old: the last picture received, not the view
            now.
          </span>
        )}
      </figcaption>
    </figure>
  );
}

/**
 * The latest GOES images with source, time and a 30-minute stale flag. No
 * image yet is the honest "not yet available" notice; an unreachable feed
 * says so instead (never an empty gallery).
 */
export function SatelliteImages({
  images,
  now = new Date(),
  status,
}: {
  images: PublicSatelliteImage[];
  now?: Date;
  status: "ok" | "unavailable";
}) {
  if (status === "unavailable")
    return <UnavailableNotice product="Satellite imagery" />;
  const views = satelliteViews(images);
  if (views.length === 0)
    return <PlaceholderNotice product="Satellite imagery" />;
  const pictures = views.filter(isWebSize);
  // An original is named once here, never again when its small copy shows above.
  const originals = views.filter((image) => !isWebSize(image));
  return (
    <div className="flex flex-col gap-4">
      <ul className="grid gap-4 sm:grid-cols-2 lg:gap-6">
        {pictures.map((image) => (
          <li className="sm:first:col-span-2" key={image.id}>
            <SatelliteFigure image={image} now={now} />
          </li>
        ))}
      </ul>
      <p className="text-body-sm text-gm-text-secondary leading-body-sm">
        {views[0]?.attribution}
      </p>
      {originals.length > 0 && (
        <details>
          <summary className="text-body text-gm-blue-ink leading-body flex min-h-11 cursor-pointer items-center font-semibold">
            Full-size pictures ({originals.length})
          </summary>
          <ul className="flex flex-wrap gap-2">
            {originals.map((image) => (
              <li key={image.id}>
                <a
                  className="border-gm-border text-body-sm text-gm-blue-ink leading-body-sm hover:border-gm-blue-ink flex min-h-11 items-center rounded-full border px-4 font-semibold"
                  href={satelliteImageSrc(image)}
                >
                  {satelliteTitle(image.title)}
                </a>
              </li>
            ))}
          </ul>
          <p className="text-caption text-gm-text-secondary leading-caption mt-2">
            10 to 30 MB each.
          </p>
        </details>
      )}
    </div>
  );
}
