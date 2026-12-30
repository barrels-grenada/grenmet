"use client";

import { AccountMenu } from "@barrelsgd/ui/components/account-menu";
import type { HeaderPerson } from "@barrelsgd/ui/lib/header-person";
import {
  readHeaderPerson,
  signOutPage,
  wasSignedIn,
} from "@barrelsgd/ui/lib/header-person";
import { useEffect, useState } from "react";

interface HeaderAccountProps {
  readonly accountUrl: string;
  readonly authUrl: string;
  readonly signInHref: string;
}

/**
 * The corner of the shared header on a static site: Sign in, then the person's
 * picture and menu once the sign-in site says who is here. The page is built
 * signed out, so it works without scripts and never waits. An app with its own
 * session passes `AccountMenu` instead.
 */
export function HeaderAccount({
  accountUrl,
  authUrl,
  signInHref,
}: HeaderAccountProps) {
  const [person, setPerson] = useState<HeaderPerson | "asking" | null>(null);
  useEffect(() => {
    let current = true;
    const ask = async () => {
      const answer = await readHeaderPerson(authUrl);
      if (current) setPerson(answer);
    };
    // The Back button can restore a page from before a sign-out.
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) ask();
    };
    if (wasSignedIn()) setPerson("asking");
    ask();
    window.addEventListener("pageshow", restored);
    return () => {
      current = false;
      window.removeEventListener("pageshow", restored);
    };
  }, [authUrl]);

  if (person === "asking") {
    return (
      <span aria-hidden="true" className="bg-muted size-11 rounded-full" />
    );
  }
  if (!person) return <AccountMenu signInHref={signInHref} user={null} />;
  return (
    <AccountMenu
      accountUrl={accountUrl}
      signOut={{ page: signOutPage(authUrl, window.location.href) }}
      user={{
        imageUrl: person.photoUrl,
        initials: person.initials,
        name: person.name,
      }}
    />
  );
}
