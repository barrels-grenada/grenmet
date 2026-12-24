"use client";

import { Camera } from "lucide-react";
import Image from "next/image";
import { useCallback, useState } from "react";
import { LINK } from "@/components/controls";
import { PHOTOS_MOST } from "@/lib/photo-rules";
import { sendPhoto } from "@/lib/send-photo";

/** One photo; words instead when it is gone or not for this person. */
function Photo({ name, src }: Readonly<{ name: string; src: string }>) {
  const [missing, setMissing] = useState(false);
  // It can fail before the scripts listen.
  const look = useCallback((image: HTMLImageElement | null) => {
    if (image?.complete && image.naturalWidth === 0) setMissing(true);
  }, []);
  return missing ? (
    <div className="w-24 text-sm">
      <p className="text-muted-foreground">Photo not available</p>
      <button
        className="min-h-12 underline underline-offset-2"
        onClick={() => setMissing(false)}
        type="button"
      >
        Try again<span className="sr-only">: {name}</span>
      </button>
    </div>
  ) : (
    <a href={src} rel="noopener" target="_blank">
      {/* Private: Next must not fetch, resize or keep it. */}
      <Image
        alt={name}
        className="size-24 rounded-md border object-cover"
        height={96}
        onError={() => setMissing(true)}
        ref={look}
        src={src}
        unoptimized
        width={96}
      />
    </a>
  );
}

/** Photos that are saved, each a link to the whole picture. */
export function Photos({
  about,
  address,
  ids,
}: Readonly<{ about: string; address: string; ids: string[] }>) {
  return ids.length === 0 ? null : (
    <ul className="flex flex-wrap gap-2">
      {ids.map((id, index) => (
        <li key={id}>
          <Photo
            name={`${about}, photo ${index + 1}`}
            src={`${address}/${encodeURIComponent(id)}`}
          />
        </li>
      ))}
    </ul>
  );
}

/**
 * Photos for a form. Each goes out as soon as it is taken; the form then carries
 * only their ids, in the field `photo_ids`.
 */
export function PhotoField({
  about,
  address,
  busy,
  fixed = false,
  ids,
  onBusy,
  onChange,
  product,
}: Readonly<{
  /** What the photos are of, for people who cannot see them. */
  about: string;
  /** `/api/photos/<org>`. */
  address: string;
  busy: boolean;
  /** The photos are saved where they belong: they cannot be taken off here. */
  fixed?: boolean;
  ids: string[];
  onBusy: (busy: boolean) => void;
  onChange: (ids: string[]) => void;
  product: "inspections" | "workorders";
}>) {
  const [problem, setProblem] = useState<string | null>(null);

  async function add(file: File) {
    onBusy(true);
    setProblem(null);
    const sent = await sendPhoto(`${address}?product=${product}`, file);
    if ("problem" in sent) setProblem(sent.problem);
    else onChange([...ids, sent.id]);
    onBusy(false);
  }

  return (
    <div className="space-y-2">
      <input name="photo_ids" type="hidden" value={ids.join(",")} />
      <Photos about={about} address={address} ids={ids} />
      <div className="flex flex-wrap gap-2">
        {ids.length < PHOTOS_MOST ? (
          <label
            className={`${LINK} focus-within:outline-ring cursor-pointer focus-within:outline-2`}
          >
            <Camera aria-hidden="true" className="size-4" />
            {busy ? "Sending the photo…" : "Add a photo"}
            <input
              accept="image/*"
              capture="environment"
              className="sr-only"
              disabled={busy}
              onChange={(event) => {
                const [file] = event.target.files ?? [];
                if (file) add(file);
                event.target.value = "";
              }}
              type="file"
            />
          </label>
        ) : null}
        {ids.length > 0 && !fixed ? (
          <button
            className={LINK}
            disabled={busy}
            onClick={() => onChange(ids.slice(0, -1))}
            type="button"
          >
            Take the last photo off
          </button>
        ) : null}
      </div>
      {problem ? <p role="alert">{problem}</p> : null}
    </div>
  );
}
