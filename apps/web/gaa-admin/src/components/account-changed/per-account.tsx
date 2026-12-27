"use client";

import { authGetStaffMe } from "@barrelsgd/api-client";
import type { SessionUserPublic } from "@barrelsgd/auth";
import { useSessionUser } from "@barrelsgd/auth";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { usePathname, useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { nameAccountOfTab } from "@/lib/api";

type Person = Pick<SessionUserPublic, "email" | "full_name" | "id">;

/** The account that opened this tab; a reload starts again. */
let openedFor: string | null = null;

/** The page the tab shows; null until the first one is up. */
let shownPath: string | null = null;

const NOT_ADMITTED = new Set([401, 403]);

/** Whether the server now knows this browser as somebody else, or as nobody. */
async function anotherIsSignedIn(id: string): Promise<boolean> {
  const { data, response } = await authGetStaffMe({ throwOnError: false });
  return data ? data.id !== id : NOT_ADMITTED.has(response.status);
}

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
function useAskAfterLink() {
  const { id } = useSessionUser();
  const path = usePathname();
  const { refresh } = useRouter();
  useEffect(() => {
    if (!cameFromAnotherPage(path)) return;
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
  }, [id, path, refresh]);
}

/** Whether `id` is another person than the one who opened the tab. */
const isAnother = (id: string) => openedFor !== null && openedFor !== id;

/** Whether a refresh brought another person's page into this tab. */
function useChangedHands(): boolean {
  const { id } = useSessionUser();
  const [first] = useState(() => {
    // The server renders for everybody.
    if (typeof window === "undefined") return id;
    openedFor ??= id;
    nameAccountOfTab(openedFor);
    return openedFor;
  });
  return first !== id;
}

/**
 * Shows the pages of the person who opened the tab. When the layout is read again for
 * another person, a notice takes the place of it all until that person goes on: what
 * was read before is still in memory.
 */
export function PerAccount({ children }: { children: ReactNode }) {
  useAskAfterLink();
  const user = useSessionUser();
  return useChangedHands() ? <AskWho user={user} /> : children;
}

/**
 * Around what a page read on the server for `user`. A link keeps the layout, so such a
 * page can be of another person than the tab: then it is not shown at all.
 */
export function PageOf({
  children,
  user,
}: {
  children: ReactNode;
  user: Person;
}) {
  return isAnother(user.id) ? <AskWho user={user} /> : children;
}

/** Takes the page's place, so it reads the account again itself when looked at. */
function AskWho({ user: { email, full_name } }: { user: Person }) {
  const { refresh } = useRouter();
  const name = full_name || email;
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
      <p>
        Not {name}? Ask {name} first. Then press the button, choose Log out of
        all apps in the account menu of the portal and sign in as yourself. That
        signs {name} out everywhere, also on other computers and phones.
      </p>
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
