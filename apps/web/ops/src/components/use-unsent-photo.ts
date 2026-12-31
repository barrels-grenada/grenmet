"use client";

import type { RefObject } from "react";
import { useEffect, useEffectEvent } from "react";
import { unsaved, unsentPhotos } from "@/lib/unsaved";

/** The link of this press, if it opens another page in the place of this one. */
function leavingBy(event: MouseEvent) {
  const link =
    event.target instanceof Element ? event.target.closest("a[href]") : null;
  if (!(link instanceof HTMLAnchorElement) || link.target === "_blank") {
    return null;
  }
  const { origin, pathname, search } = window.location;
  const samePage = link.href.startsWith(`${origin}${pathname}${search}#`);
  const stays = samePage || event.ctrlKey || event.metaKey || event.shiftKey;
  return stays ? null : link;
}

const IOS = /iPhone|iPad|iPod/u;

/** An iPad says that it is a Mac, but no Mac has a touch screen. */
function neverAsks() {
  const { maxTouchPoints, userAgent } = navigator;
  return (
    IOS.test(userAgent) ||
    (maxTouchPoints > 1 && userAgent.includes("Macintosh"))
  );
}

/** The link that was stopped once: pressed again, the person means it. */
let stopped: HTMLAnchorElement | null = null;

/** This form holds a new change: a link that was stopped before is stopped again. */
export function holdUnsaved(form: HTMLFormElement) {
  stopped = null;
  unsaved.add(form);
}

/**
 * Safari on an iPhone or iPad never asks before a page is left. There a link of a
 * page with typed text that is not saved says so first, and works when it is
 * pressed again. One form speaks for all of the page.
 */
export function useUnsavedText(
  form: RefObject<HTMLFormElement | null>,
  onStopped: () => void
) {
  const say = useEffectEvent(onStopped);
  useEffect(() => {
    if (!neverAsks()) return;
    const own = form.current;
    const stop = (event: MouseEvent) => {
      if (event.defaultPrevented || !own || !unsaved.has(own)) return;
      const link = leavingBy(event);
      if (!link || link === stopped) return;
      stopped = link;
      event.preventDefault();
      event.stopPropagation();
      say();
    };
    document.addEventListener("click", stop, true);
    return () => document.removeEventListener("click", stop, true);
  }, [form]);
}

/** Brings it into view, also out of a part that was folded in meanwhile. */
function showAt(place: HTMLElement | null) {
  let fold = place?.closest("details");
  while (fold) {
    fold.open = true;
    fold = fold.parentElement?.closest("details");
  }
  place?.focus();
}

/**
 * While `open`, this page holds a photo that leaving would lose. Safari on an
 * iPhone never asks before a page is left, so a link shows `where` it is instead.
 */
export function useUnsentPhoto(
  open: boolean,
  where: RefObject<HTMLElement | null>
) {
  useEffect(() => {
    if (!open) return;
    const held = {};
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    const stop = (event: MouseEvent) => {
      if (!leavingBy(event)) return;
      event.preventDefault();
      event.stopPropagation();
      showAt(where.current);
    };
    unsaved.add(held);
    unsentPhotos.add(held);
    window.addEventListener("beforeunload", warn);
    document.addEventListener("click", stop, true);
    return () => {
      unsaved.delete(held);
      unsentPhotos.delete(held);
      window.removeEventListener("beforeunload", warn);
      document.removeEventListener("click", stop, true);
    };
  }, [open, where]);
}
