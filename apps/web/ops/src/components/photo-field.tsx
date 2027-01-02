"use client";

import { Camera } from "lucide-react";
import Image from "next/image";
import { useCallback, useRef, useState } from "react";
import { LINK } from "@/components/controls";
import { useUnsentPhoto } from "@/components/use-unsent-photo";
import { useWriter } from "@/components/writer";
import { PHOTO_STAYS, PHOTOS_MOST } from "@/lib/photo-rules";
import { readyPhoto, sendPhoto } from "@/lib/send-photo";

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
        Try again <span className="sr-only">{name}</span>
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

interface Unsent {
  photo: Blob;
  /** Made small already, so only the sending is left. */
  ready: boolean;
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
  most = PHOTOS_MOST,
  onBusy,
  onChange,
  onUnsent,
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
  most?: number;
  onBusy: (busy: boolean) => void;
  onChange: (ids: string[]) => void;
  /** Whether a photo waits here that did not go out. */
  onUnsent?: (waits: boolean) => void;
  product: "inspections" | "tenancies" | "workorders";
}>) {
  const writer = useWriter();
  const [problem, setProblem] = useState<string | null>(null);
  /** Not sent yet. The camera keeps no copy, so it stays here to try again. */
  const [unsent, setUnsent] = useState<Unsent | null>(null);
  const [off, setOff] = useState(false);
  const words = useRef<HTMLParagraphElement>(null);
  useUnsentPhoto(unsent !== null, words);

  function hold(next: Unsent | null) {
    setUnsent(next);
    onUnsent?.(next !== null);
  }

  async function add(given: Unsent) {
    onBusy(true);
    setProblem(null);
    hold(given);
    const ready = given.ready
      ? { photo: given.photo }
      : await readyPhoto(given.photo);
    if ("photo" in ready) {
      // The small one is kept from here on: the whole one takes much memory.
      hold({ photo: ready.photo, ready: true });
      const sent = await sendPhoto(
        `${address}?product=${product}`,
        ready.photo,
        writer
      );
      // Before `onChange`: what the photo is for may start work of its own there.
      onBusy(false);
      if ("problem" in sent) {
        setProblem(sent.problem);
      } else {
        hold(null);
        onChange([...ids, sent.id]);
      }
    } else {
      onBusy(false);
      setProblem(ready.problem);
    }
  }

  return (
    <div className="space-y-2">
      <input
        data-no-draft=""
        name="photo_ids"
        type="hidden"
        value={ids.join(",")}
      />
      <Photos about={about} address={address} ids={ids} />
      <div className="flex flex-wrap gap-2">
        {ids.length < most && (busy || !unsent) ? (
          <label
            className={`${LINK} focus-within:outline-ring cursor-pointer focus-within:outline-2`}
          >
            <Camera aria-hidden="true" className="size-4" />
            {busy ? "Sending the photo…" : "Add a photo"}
            <input
              accept="image/*"
              // A document may be a picture that is on the device already.
              capture={product === "tenancies" ? undefined : "environment"}
              className="sr-only"
              data-no-draft=""
              disabled={busy}
              onChange={(event) => {
                const [file] = event.target.files ?? [];
                if (file) add({ photo: file, ready: false });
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
            onClick={() => {
              setOff(true);
              onChange(ids.slice(0, -1));
            }}
            type="button"
          >
            Take the last photo off
          </button>
        ) : null}
      </div>
      {off ? <p role="status">{PHOTO_STAYS}</p> : null}
      {unsent && busy ? (
        <p className="sr-only" ref={words} role="status" tabIndex={-1}>
          The photo is on its way. Wait a moment.
        </p>
      ) : null}
      {problem ? (
        <p className="outline-none" ref={words} role="alert" tabIndex={-1}>
          {problem}
        </p>
      ) : null}
      {unsent && !busy ? (
        <div className="flex flex-wrap gap-2">
          <button className={LINK} onClick={() => add(unsent)} type="button">
            Send this photo again
          </button>
          <button
            className={LINK}
            onClick={() => {
              hold(null);
              setProblem(null);
            }}
            type="button"
          >
            Leave it out
          </button>
        </div>
      ) : null}
    </div>
  );
}
