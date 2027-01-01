import { cn } from "@barrelsgd/ui/lib/utils";
import Image from "next/image";
import type { Picture } from "@/lib/content";
import { STORY_IMAGES } from "@/lib/story-images";

interface StoryPicture {
  alt: string;
  caption: string | null;
  credit: string | null;
  license?: { label: string; url: string };
  source?: string;
  src: string;
}

export function StoryImage({
  article,
  compact = false,
  wide = false,
  priority = false,
  className,
}: {
  article: { section: string; slug: string; picture?: Picture };
  compact?: boolean;
  wide?: boolean;
  priority?: boolean;
  className?: string;
}) {
  // The editor's picture, else the archive one chosen for this address.
  const image: StoryPicture | undefined = article.picture
    ? { ...article.picture, caption: null }
    : STORY_IMAGES[`${article.section}/${article.slug}`];
  if (!image) return null;
  return (
    <figure className={cn("mb-5", compact && "max-w-56", className)}>
      <div
        className={cn(
          "relative overflow-hidden",
          compact || wide ? "aspect-[2/1]" : "aspect-[3/2]"
        )}
      >
        <Image
          alt={image.alt}
          className="object-cover"
          fill
          preload={priority}
          sizes={compact ? "224px" : "(max-width: 768px) 100vw, 640px"}
          src={image.src}
        />
      </div>
      {image.caption || image.credit ? (
        <figcaption className="text-signal-muted mt-2 text-xs leading-relaxed">
          {image.caption}{" "}
          {image.source ? (
            <a className="underline underline-offset-2" href={image.source}>
              {image.credit}
            </a>
          ) : (
            image.credit
          )}
          {image.license ? (
            <>
              {" "}
              ·{" "}
              <a
                className="underline underline-offset-2"
                href={image.license.url}
              >
                {image.license.label}
              </a>
            </>
          ) : null}
        </figcaption>
      ) : null}
    </figure>
  );
}
