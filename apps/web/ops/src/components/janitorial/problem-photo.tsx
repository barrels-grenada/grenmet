"use client";

import { useJanitorialProblemPhotoLink } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Skeleton } from "@barrelsgd/ui/components/ui/skeleton";
import Image from "next/image";
import { useState } from "react";

// The API signs a link for five minutes; ask again a minute before that.
const LINK_FRESH_MS = 4 * 60_000;

/** One private photo of a report, through a short-lived link. */
export function ProblemPhoto({
  label,
  photoId,
  problemId,
}: {
  /** e.g. "Photo 1 of 2". */
  label: string;
  photoId: string;
  problemId: string;
}) {
  const link = useJanitorialProblemPhotoLink(
    { path: { photo_id: photoId, problem_id: problemId } },
    { query: { gcTime: LINK_FRESH_MS, staleTime: LINK_FRESH_MS } }
  );
  // The link whose picture did not load, for example because it ran out.
  const [broken, setBroken] = useState<string | null>(null);
  const url = link.data?.url;

  if (link.isError || (url !== undefined && url === broken)) {
    return (
      <div
        className="flex aspect-4/3 flex-col items-center justify-center gap-3 rounded-lg border border-dashed p-4 text-center text-sm"
        role="alert"
      >
        {label} could not be loaded
        <Button
          aria-label={`Try ${label} again`}
          className="min-h-11 lg:min-h-0"
          disabled={link.isFetching}
          onClick={() => link.refetch()}
          type="button"
          variant="outline"
        >
          Try again
        </Button>
      </div>
    );
  }
  if (url === undefined) {
    return (
      <Skeleton
        aria-label={`${label} is loading`}
        className="aspect-4/3 rounded-lg"
        role="status"
      />
    );
  }
  return (
    <a
      className="bg-muted focus-visible:ring-ring relative block aspect-4/3 overflow-hidden rounded-lg outline-none focus-visible:ring-2"
      href={url}
      rel="noopener noreferrer"
      target="_blank"
    >
      <Image
        alt={`${label}, opens full size in a new tab`}
        className="object-contain"
        fill
        onError={() => setBroken(url)}
        sizes="(min-width: 1024px) 30vw, 100vw"
        src={url}
        unoptimized
      />
    </a>
  );
}
