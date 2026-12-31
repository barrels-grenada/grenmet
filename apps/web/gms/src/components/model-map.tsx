import type { PublicSatelliteImage } from "@barrelsgd/api-client";
import { MapPinIcon } from "lucide-react";
import Image from "next/image";
import { Measure } from "@/components/measure";
import { postedLabel } from "@/lib/clock";
import { satelliteImageSrc } from "@/lib/satellite";

/** ECMWF draws every map on this canvas; we show the part around Grenada. */
const CANVAS = { height: 1800, width: 2000 };

/** The part shown (16:9) and where Grenada lies, in the canvas's pixels. */
const FRAMES = {
  waves: {
    grenada: [1614, 779],
    height: 405,
    left: 1210,
    top: 575,
    width: 720,
  },
  wind: { grenada: [1582, 734], height: 405, left: 1190, top: 530, width: 720 },
} as const;

/** ECMWF's own wave colours up to 6 m, so the legend matches the map. */
const WAVE_BANDS = [
  { colour: "#0080ff", high: 1, low: 0.5 },
  { colour: "#739fff", high: 2, low: 1 },
  { colour: "#20ff00", high: 3, low: 2 },
  { colour: "#ffff00", high: 4, low: 3 },
  { colour: "#ffd900", high: 6, low: 4 },
];

/** 10 m/s, where the map's yellow starts, in knots. */
const WIND_SHADED_KT = 19.4;

const percent = (part: number, whole: number) => `${(part / whole) * 100}%`;

function WaveLegend() {
  return (
    <ul className="flex flex-wrap gap-x-3 gap-y-1">
      {WAVE_BANDS.map(({ colour, high, low }) => (
        <li className="flex items-center gap-1.5" key={low}>
          <span
            aria-hidden="true"
            className="size-3 rounded-sm border border-current/30"
            style={{ backgroundColor: colour }}
          />
          <Measure measure={{ high, low, places: 1, quantity: "height" }} />
        </li>
      ))}
    </ul>
  );
}

/**
 * An ECMWF map of the wind or the waves, cut to the eastern Caribbean with
 * Grenada marked. It is model output, so it always says so.
 */
export function ModelMap({
  image,
  kind,
  now = new Date(),
}: {
  image: PublicSatelliteImage;
  kind: "waves" | "wind";
  now?: Date;
}) {
  const frame = FRAMES[kind];
  const [x, y] = frame.grenada;
  return (
    <figure className="text-caption leading-caption flex flex-col gap-1.5">
      <div className="rounded-gm-card relative aspect-video w-full overflow-clip bg-white">
        <Image
          alt={
            kind === "wind"
              ? "Map of the wind over the eastern Caribbean, with Grenada marked"
              : "Map of wave heights over the eastern Caribbean, with Grenada marked"
          }
          className="absolute max-w-none"
          height={CANVAS.height}
          src={satelliteImageSrc(image)}
          style={{
            height: percent(CANVAS.height, frame.height),
            left: percent(-frame.left, frame.width),
            top: percent(-frame.top, frame.height),
            width: percent(CANVAS.width, frame.width),
          }}
          unoptimized
          width={CANVAS.width}
        />
        <span
          aria-hidden="true"
          className="text-gm-navy absolute flex -translate-x-1/2 -translate-y-full flex-col items-center"
          style={{
            left: percent(x - frame.left, frame.width),
            top: percent(y - frame.top, frame.height),
          }}
        >
          <span className="bg-gm-navy text-gm-text-inverse rounded-full px-2 py-0.5 font-bold">
            Grenada
          </span>
          <MapPinIcon className="-mt-0.5 size-5 fill-white" />
        </span>
      </div>
      <figcaption className="flex flex-col gap-1 px-1">
        {kind === "wind" ? (
          <p>
            Arrows show where the wind blows; longer is stronger. Yellow:{" "}
            <Measure
              measure={{ low: WIND_SHADED_KT, places: 0, quantity: "speed" }}
            />{" "}
            or more.
          </p>
        ) : (
          <WaveLegend />
        )}
        <p className="opacity-80">
          {postedLabel(image.observed_at, now)} · Computer model, not an
          official GMS forecast · ECMWF, CC BY 4.0, cropped
        </p>
      </figcaption>
    </figure>
  );
}
