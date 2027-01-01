"use client";

import type { ImageProps } from "next/image";
import Image from "next/image";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";

// The API limits how many pictures one account may ask for in a minute. The
// waits add up to more than a minute, so a refused picture gets through.
export const RETRY_DELAYS_MS = [5000, 15_000, 45_000];

type RetryingImageProps = Omit<ImageProps, "src" | "onError"> & {
  alt: string;
  /** Shown once every retry has failed. */
  fallback: (retry: () => void) => ReactNode;
  src: string;
};

/**
 * A `fill` picture that is only asked for when it is on, or near, the screen,
 * and that is asked for again after a failure. Give it `key={src}`.
 */
export function RetryingImage({
  alt,
  fallback,
  preload,
  src,
  ...props
}: RetryingImageProps) {
  const [seen, setSeen] = useState(Boolean(preload));
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<"loading" | "waiting" | "failed">(
    "loading"
  );
  const [failures, setFailures] = useState(0);
  const placeholder = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const element = placeholder.current;
    if (seen || !element) return;
    if (typeof IntersectionObserver === "undefined") {
      setSeen(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setSeen(true);
      },
      { rootMargin: "200px" }
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [seen]);

  useEffect(() => {
    if (status !== "waiting") return;
    const timer = setTimeout(
      () => {
        setAttempt((current) => current + 1);
        setStatus("loading");
      },
      RETRY_DELAYS_MS[failures - 1]
    );
    return () => clearTimeout(timer);
  }, [status, failures]);

  if (!seen) {
    return (
      <span className="absolute inset-0" ref={placeholder}>
        <span className="sr-only">{alt}</span>
      </span>
    );
  }
  if (status === "waiting") {
    return (
      <span className="text-muted-foreground absolute inset-0 flex items-center justify-center text-xs">
        <span className="sr-only">{alt}: </span>
        Loading…
      </span>
    );
  }
  if (status === "failed") {
    return fallback(() => {
      setFailures(0);
      setAttempt((current) => current + 1);
      setStatus("loading");
    });
  }
  return (
    <Image
      {...props}
      alt={alt}
      key={attempt}
      onError={() => {
        setStatus(failures < RETRY_DELAYS_MS.length ? "waiting" : "failed");
        setFailures((current) => current + 1);
      }}
      preload={preload}
      // A new address each time, so the browser does not reuse the failure.
      src={attempt === 0 ? src : `${src}?attempt=${attempt}`}
    />
  );
}
