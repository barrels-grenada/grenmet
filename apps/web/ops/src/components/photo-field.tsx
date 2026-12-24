"use client";

import { Camera } from "lucide-react";
import Image from "next/image";
import { useState } from "react";
import { LINK } from "@/components/controls";
import { PHOTOS_MOST } from "@/lib/photo-rules";
import { sendPhoto } from "@/lib/send-photo";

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
          <a
            href={`${address}/${encodeURIComponent(id)}`}
            rel="noopener"
            target="_blank"
          >
            {/* Private: Next must not fetch, resize or keep it. */}
            <Image
              alt={`${about}, photo ${index + 1}`}
              className="size-24 rounded-md border object-cover"
              height={96}
              src={`${address}/${encodeURIComponent(id)}`}
              unoptimized
              width={96}
            />
          </a>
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
  most = PHOTOS_MOST,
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
  most?: number;
  onBusy: (busy: boolean) => void;
  onChange: (ids: string[]) => void;
  product: "inspections" | "tenancies" | "workorders";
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
        {ids.length < most ? (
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
