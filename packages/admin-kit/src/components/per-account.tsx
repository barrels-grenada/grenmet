"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { usePathname, useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { useEffect, useTransition } from "react";

/** The account that opened this tab; a reload starts again. */
let openedFor: string | null = null;

/** Whether another person's page came to this tab, in any layout of the app. */
let changedHands = false;

/**
 * `"no"` while the tab shows the person who opened it, `"yes"` when another person's page
 * came, and `"back"` when the first one is signed in again after that, also in a layout
 * that is new on the screen. Outside the component on purpose, like `cameFromAnotherPage`.
 */
function handsOf(id: string): "back" | "no" | "yes" {
  // The server renders for everybody.
  if (typeof window === "undefined") return "no";
  openedFor ??= id;
  if (openedFor !== id) {
    changedHands = true;
    return "yes";
  }
  return changedHands ? "back" : "no";
}

/** Whether `id` is another person than the one who opened the tab. */
const isAnother = (id: string) => openedFor !== null && openedFor !== id;

/** The page the tab shows; null until the first one is up. */
let shownPath: string | null = null;

/**
 * Whether the tab came to `path` from another page. Outside the hook on purpose: the
 * React Compiler moves the reading of a module variable past the line that sets it.
 */
function cameFromAnotherPage(path: string): boolean {
  const before = shownPath;
  shownPath = path;
  return before !== null && before !== path;
}

/** What a person does on a page: typing, choosing, and a press on a button or a field. */
const WORK = ["input", "change", "click"] as const;

const CONTROLS =
  "button, input, select, textarea, label, summary, [contenteditable], [role=button], [role=checkbox], [role=combobox], [role=menuitem], [role=option], [role=radio], [role=switch], [role=tab]";

function isWork(event: Event): boolean {
  if (event.type !== "click") return true;
  return (
    event.target instanceof Element && event.target.closest(CONTROLS) !== null
  );
}

/**
 * A link inside the app brings a new page and keeps the layout, with the person it was
 * read for. So each new page asks who is signed in, and has the layout read again when
 * that is another person. An answer that comes after something was typed or chosen is left alone,
 * so that a slow line costs nobody their words. So this is a help and no guarantee: until
 * the answer is there, the page of one person can stand under the name of another. A save
 * is still compared by the server, and the next link asks again. Returns whether the layout is being read again.
 */
function useAskAfterLink(
  id: string,
  anotherIsSignedIn: PerAccountProps["anotherIsSignedIn"]
): boolean {
  const path = usePathname();
  const { refresh } = useRouter();
  const [reading, startReading] = useTransition();
  useEffect(() => {
    if (!(cameFromAnotherPage(path) && anotherIsSignedIn)) return;
    let tooLate = false;
    const leaveAlone = () => {
      tooLate = true;
    };
    const onWork = (event: Event) => {
      if (isWork(event)) leaveAlone();
    };
    for (const type of WORK) document.addEventListener(type, onWork, true);
    anotherIsSignedIn(id).then(
      (changed) => {
        if (changed && !tooLate) startReading(() => refresh());
      },
      // No answer: a save is still compared by the server.
      () => undefined
    );
    return () => {
      leaveAlone();
      for (const type of WORK) document.removeEventListener(type, onWork, true);
    };
  }, [anotherIsSignedIn, id, path, refresh]);
  return reading;
}

export interface PerAccountProps {
  readonly account: { readonly id: string; readonly name: string };
  /**
   * Asks the server, after a link inside the app, whether this browser is signed in
   * as somebody else than `id`, or as nobody. Keep it outside the component.
   */
  readonly anotherIsSignedIn?: (id: string) => Promise<boolean>;
  readonly children: ReactNode;
  /** What somebody who is not this person does to sign in as themselves. */
  readonly notYou: ReactNode;
}

/**
 * Shows the pages of the person who opened the tab. When the layout is read again for
 * another person, a notice takes the place of it all until that person goes on: what
 * was read before is still in memory. For the same reason the first person gets the
 * page back only with a full load.
 */
export function PerAccount({
  account,
  anotherIsSignedIn,
  children,
  notYou,
}: PerAccountProps) {
  const reading = useAskAfterLink(account.id, anotherIsSignedIn);
  const hands = handsOf(account.id);
  if (hands === "yes") return <AskWho name={account.name} notYou={notYou} />;
  if (hands === "back") return <LoadAgain />;
  // Nothing can be typed that the notice would take away a moment later.
  return (
    <div className="contents" inert={reading}>
      {children}
    </div>
  );
}

/**
 * Around what a page read on the server for `account`. A link keeps the layout, so such
 * a page can be of another person than the tab: then it is not shown at all.
 */
export function PageOfAccount({
  account,
  children,
  notYou,
}: Omit<PerAccountProps, "anotherIsSignedIn">) {
  return isAnother(account.id) ? (
    <AskWho name={account.name} notYou={notYou} />
  ) : (
    children
  );
}

function LoadAgain() {
  useEffect(() => {
    window.location.reload();
  }, []);
  return (
    <p className="m-4 text-sm" role="status">
      Loading the page again.
    </p>
  );
}

/** Takes the page's place, so it reads the account again itself when looked at. */
function AskWho({ name, notYou }: { name: string; notYou: ReactNode }) {
  const { refresh } = useRouter();
  useEffect(() => {
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh]);
  return (
    <div
      className="m-4 max-w-xl space-y-3 rounded-md border p-4 text-sm"
      role="alert"
    >
      <p className="font-medium">{name} is signed in now</p>
      <p>
        Somebody else opened this tab. What was typed here before and not saved
        is no longer on this page.
      </p>
      <p>{notYou}</p>
      <Button
        className="min-h-11"
        onClick={() => window.location.reload()}
        type="button"
      >
        Go on as {name}
      </Button>
    </div>
  );
}
