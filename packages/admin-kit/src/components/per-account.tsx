"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { usePathname, useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";

/** The account that opened this tab; a reload starts again. */
let openedFor: string | null = null;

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

/**
 * A link inside the app brings a new page and keeps the layout, with the person it was
 * read for. So each new page asks who is signed in, and has the layout read again when
 * that is another person. On a page that just opened, little is typed that could be lost.
 */
function useAskAfterLink(
  id: string,
  anotherIsSignedIn: PerAccountProps["anotherIsSignedIn"]
) {
  const path = usePathname();
  const { refresh } = useRouter();
  useEffect(() => {
    if (!(cameFromAnotherPage(path) && anotherIsSignedIn)) return;
    let left = false;
    anotherIsSignedIn(id).then(
      (changed) => {
        if (changed && !left) refresh();
      },
      // No answer: a save is still compared by the server.
      () => undefined
    );
    return () => {
      left = true;
    };
  }, [anotherIsSignedIn, id, path, refresh]);
}

/** Whether a refresh brought another person's page into this tab. */
function useChangedHands(id: string): boolean {
  const [first] = useState(() => {
    // The server renders for everybody.
    if (typeof window === "undefined") return id;
    openedFor ??= id;
    return openedFor;
  });
  return first !== id;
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
 * was read before is still in memory.
 */
export function PerAccount({
  account,
  anotherIsSignedIn,
  children,
  notYou,
}: PerAccountProps) {
  useAskAfterLink(account.id, anotherIsSignedIn);
  return useChangedHands(account.id) ? (
    <AskWho name={account.name} notYou={notYou} />
  ) : (
    children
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
