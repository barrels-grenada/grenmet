import type { PublicSatelliteImage } from "@barrelsgd/api-client";
import { SwipeRow } from "@barrelsgd/ui/components/swipe-row";
import Image from "next/image";
import { ModelMap } from "@/components/model-map";
import { postedLabel } from "@/lib/clock";
import { isSatelliteStale } from "@/lib/freshness";
import {
  isWebSize,
  modelMap,
  satelliteImageSrc,
  satelliteTitle,
  satelliteViews,
} from "@/lib/satellite";

/**
 * What the three picture tabs show. Pictures only: the figures stand in the
 * forecast tabs at the top of the page (owner, 23 Dec 2026). A tab without a
 * picture gets nothing here and says so itself.
 */
export function pictureStages(
  images: PublicSatelliteImage[],
  now = new Date()
): Partial<Record<"satellite" | "seas" | "wind", React.ReactNode>> {
  const wind = modelMap(images, "wind", now);
  const waves = modelMap(images, "waves", now);
  return {
    satellite: satelliteStage(images, now),
    seas: waves && <ModelMap image={waves} kind="waves" now={now} />,
    wind: wind && <ModelMap image={wind} kind="wind" now={now} />,
  };
}

/** The satellite views side by side: swipe from clouds to dust and lightning. */
function satelliteStage(images: PublicSatelliteImage[], now: Date) {
  // Only a picture made for the web: the full-size ones are 20 MB and more.
  const views = satelliteViews(images).filter(isWebSize);
  if (views.length === 0) return null;
  return (
    // The arrows stand on the picture, not on the words under it.
    <SwipeRow buttonClassName="top-[45%]" label="Satellite views">
      {views.map((image, index) => (
        <li
          className={`shrink-0 snap-start ${views.length > 1 ? "w-[92%]" : "w-full"}`}
          key={image.id}
        >
          <figure className="text-caption leading-caption flex flex-col gap-1.5">
            <div className="rounded-gm-card relative aspect-video overflow-clip bg-black">
              <Image
                alt={`Satellite view: ${satelliteTitle(image.title)}`}
                className="object-cover"
                fill
                loading={index === 0 ? undefined : "lazy"}
                src={satelliteImageSrc(image)}
                unoptimized
              />
            </div>
            <figcaption className="px-1">
              <span className="text-body-sm leading-body-sm font-bold">
                {satelliteTitle(image.title)}
              </span>
              <span className="block opacity-80">
                {postedLabel(image.observed_at, now)}
                {isSatelliteStale(image.observed_at, now) &&
                  " (not the latest)"}{" "}
                · NOAA GOES-19, public domain
              </span>
            </figcaption>
          </figure>
        </li>
      ))}
    </SwipeRow>
  );
}
